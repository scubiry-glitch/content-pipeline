import {prepareMnRunClaimWithFailover} from '../../../src/modules/meeting-notes/runs/workerFailover.js';
import { it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { createDispatch, requestReview } from '../../../src/kernel/operations/dispatch.js';
import { pendingInfographicWorkspaces } from '../../../src/modules/content-library/infographics/remoteWorker.js';
import { processNextRemoteInfographicJob } from '../../../src/modules/content-library/infographics/remoteQueue.js';
import { RunQueue } from '../../../src/modules/meeting-notes/runs/runQueue.js';

const VALID_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGMQMgmrmLUHAAYnAmsO3tV6AAAAAElFTkSuQmCC';

it('支持首选选举、失败冷却重试切换、offline接管、信息图备援及隐私隔离', async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await db.connect();
  try {
    await db.query('BEGIN');
    const schema = 'dispatch_' + randomUUID().replaceAll('-', '');
    await db.query(
      'CREATE SCHEMA ' +
        schema +
        '; SET LOCAL search_path=' +
        schema +
        '; CREATE TABLE workspaces(id uuid PRIMARY KEY, created_at timestamptz DEFAULT now())',
    );
    const ws = randomUUID();
    await db.query('INSERT INTO workspaces(id) VALUES ($1)', [ws]);
    await db.query("SELECT set_config('app.workspace_id',$1,true)", [ws]);

    for (const file of [
      'src/modules/content-library/migrations/031-infographic-remote-queue.sql',
      'src/modules/content-library/migrations/039-dispatch.sql',
      'src/modules/content-library/migrations/040-dispatch-retry-fallback.sql',
      'src/modules/content-library/migrations/045-worker-redundancy.sql',
      'src/modules/content-library/migrations/046-infographic-consumers.sql',
    ]) {
      const sql = readFileSync(file, 'utf8');
      await db.query(sql);
      await db.query(sql);
    }
    await db.query(`
      CREATE TABLE IF NOT EXISTS content_model_job_cache (
        workspace_id uuid NOT NULL REFERENCES workspaces(id),
        job text NOT NULL,
        input_hash char(64) NOT NULL,
        output text NOT NULL,
        PRIMARY KEY (workspace_id, job, input_hash)
      );
    `);

    const query = (sql: string, args?: any[]) => db.query(sql, args);
    expect(await pendingInfographicWorkspaces(query)).toEqual([]);
    const tx = async <T>(id: string, fn: (client: { query: typeof query }) => Promise<T>) => {
      expect(id).toBe(ws);
      return fn({ query });
    };
    const slots = new RunQueue(1);
    const local = createDispatch({
      query,
      tx,
      worker: 'laptop-worker',
      slots,
      features: ['meeting', 'review', 'document'],
    });
    const macMini = createDispatch({
      query,
      tx,
      worker: 'local-mac',
      features: ['meeting', 'review', 'document', 'infographic'],
    });
    const cloud = createDispatch({
      query,
      tx,
      worker: 'volcano-beijing',
      features: ['document', 'infographic'],
    });

    try {
      await Promise.all([local.tick(), macMini.tick(), cloud.tick()]);
      cloud.enable('meeting');
      await cloud.tick();
      await db.query(`CREATE TABLE mn_runs(id uuid PRIMARY KEY, workspace_id uuid NOT NULL,
        state text, target_worker text, preferred_worker text, failed_workers jsonb, created_at timestamptz,
        next_retry_at timestamptz, metadata jsonb)`);
      const id=randomUUID();
      await db.query(`INSERT INTO mn_runs VALUES($1,$2,'queued','cloud-worker-14','cloud-worker-14','{}',now(),NULL,'{"routeMode":"locked"}')`,[id,ws]);
      const gate=(instance:string)=>prepareMnRunClaimWithFailover({query},{runId:id,node:'volcano-beijing',dispatchInstance:instance});
      expect((await gate(cloud.instance)).allowed).toBe(true);
      expect((await gate(randomUUID())).allowed).toBe(false);
      await db.query("UPDATE mn_runs SET target_worker='local-mac', preferred_worker='local-mac' WHERE workspace_id=$1",[ws]);
      expect((await gate(cloud.instance)).allowed).toBe(false);
      let n = 0;
      const work = async () => {
        n++;
      };
      // 默认本机优先。暂停本工作区后，北京接管。
      expect(await cloud.run(ws, 'document', work)).toBe(false);
      expect(await macMini.run(ws, 'document', async()=>{})).toBe(true);
      await db.query("UPDATE dispatch_workers SET paused=true WHERE workspace_id=$1 AND worker='local-mac'",[ws]);
      expect(await local.run(ws, 'document', work)).toBe(false);
      expect(await cloud.run(ws, 'document', work)).toBe(true);

      // volcano-beijing 绝对禁止领取 review，即便传入 wrong feature
      expect(await cloud.run(ws, 'review', work)).toBe(false);

      // laptop-worker 领取 review
      expect(await requestReview({ query }, ws)).toBe(true);
      expect(await local.run(ws, 'review', work)).toBe(true);
      expect(await local.run(ws, 'review', work)).toBe(false);

      // cloud 失败后进入 cooldown → laptop-worker 在 retry 时间到达后立即接管完成
      await expect(
        cloud.run(ws, 'document', async () => {
          throw Error('HTTP 503 transient');
        }),
      ).rejects.toThrow('503');
      await db.query("UPDATE dispatch_tasks SET next_retry_at=now() WHERE workspace_id=$1 AND task='document'", [ws]);
      const release = slots.reserveBackground()!;
      expect(await local.run(ws, 'document', work)).toBe(false);
      release();
      expect(await local.run(ws, 'document', work)).toBe(true);

      const backup = createDispatch({query,tx,worker:'vm46',features:['document','meeting','review']});
      try {
        await backup.tick();
        expect(await backup.run(ws,'review',work)).toBe(false);
        await db.query("UPDATE dispatch_workers SET paused=true WHERE workspace_id=$1 AND worker='volcano-beijing'",[ws]);
        expect(await backup.run(ws,'document',async()=>{})).toBe(true);
        await db.query("UPDATE dispatch_workers SET paused=false WHERE workspace_id=$1",[ws]);
      } finally { await backup.stop(); }
      // laptop-worker 离线 → local-mac 接管新 review
      await local.stop();
      await db.query(
        "UPDATE dispatch_workers SET heartbeat=now()-interval '100 seconds' WHERE workspace_id=$1 AND worker='laptop-worker'",
        [ws],
      );
      expect(await requestReview({ query }, ws)).toBe(true);
      expect(await macMini.run(ws, 'review', work)).toBe(true);

      // 两台本地都离线时，volcano-beijing 依然永不领取 review
      await macMini.stop();
      await db.query(
        "UPDATE dispatch_workers SET heartbeat=now()-interval '100 seconds' WHERE workspace_id=$1 AND worker='local-mac'",
        [ws],
      );
      expect(await requestReview({ query }, ws)).toBe(true);
      expect(await cloud.run(ws, 'review', work)).toBe(false);

      // 恢复 macMini 用于信息图 failover 测试：volcano-beijing 失败 → local-mac 接管成功
      await db.query("UPDATE dispatch_workers SET heartbeat=now() WHERE workspace_id=$1 AND worker='local-mac'", [ws]);
      const inserted = await db.query(
        `INSERT INTO content_infographic_jobs
           (workspace_id, line_key, actor_id, input_hash, revision, destination, system_prompt, user_prompt, status, target_worker, preferred_worker)
         VALUES ($1, 'line-1', 'actor-1', repeat('a', 64), 'rev-1', 'https://bella-openapi.ke.com/v1/images/generations', 'sys', '{}', 'queued', 'volcano-beijing', 'volcano-beijing')
         RETURNING id::text`,
        [ws],
      );
      const jobId = inserted.rows[0].id as string;
      const legacy = await db.query(
        "UPDATE content_infographic_jobs SET status='running',claimed_by='legacy-quality' WHERE workspace_id=$1 AND id=$2 RETURNING id",
        [ws,jobId]);
      expect(legacy.rowCount).toBe(0);
      const failOnce = await processNextRemoteInfographicJob({
        listWorkspaces: async () => [ws],
        withWorkspace: tx as any,
        renderer: {
          destination: 'https://bella-openapi.ke.com/v1/images/generations',
          render: vi.fn(async () => {
            throw Error('Bella 出图网关返回 HTTP 503');
          }),
        },
        workerId: 'volcano-beijing', instance:cloud.instance,
      });
      expect(failOnce.status).toBe('retrying');
      expect(await pendingInfographicWorkspaces(query)).toEqual([]);
      await db.query('UPDATE content_infographic_jobs SET next_retry_at=now() WHERE id=$1::uuid', [jobId]);
      expect(await pendingInfographicWorkspaces(query)).toEqual([ws]);
      const succeedMac = await processNextRemoteInfographicJob({
        listWorkspaces: async () => [ws],
        withWorkspace: tx as any,
        renderer: {
          destination: 'https://bella-openapi.ke.com/v1/images/generations',
          render: vi.fn(async () => ({ mimeType: 'image/png', data: VALID_PNG })),
        },
        workerId: 'local-mac', instance:macMini.instance,
      });
      expect(succeedMac).toEqual({ processed: true, jobId, status: 'succeeded' });
      expect(n).toBe(4);
    } finally {
      await local.stop();
      await macMini.stop();
      await cloud.stop();
    }
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
});
