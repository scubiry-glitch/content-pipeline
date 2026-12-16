// api/tests/unit/content-library/remote-infographic-queue.test.ts
import { describe, expect, it, vi } from 'vitest';
import {
  configuredRemoteInfographicWorker,
  enqueueRemoteInfographicJob,
  processNextRemoteInfographicJob,
  readRemoteInfographicJob,
} from '../../../src/modules/content-library/infographics/remoteQueue.js';
import type { InfographicRenderer } from '../../../src/modules/content-library/infographics/renderer.js';

const VALID_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGMQMgmrmLUHAAYnAmsO3tV6AAAAAElFTkSuQmCC';

function createInfographicMockDb(
  ws: string,
  jobId: string,
  initialWorkers: Array<{ worker: string; features: string[]; free: number }> = [],
) {
  const cache = new Map<string, string>();
  const jobs: Array<any> = [];
  const workers = initialWorkers.map(w=>({...w,instance:'registered'}));
  let dailyCalls = 0;

  const fakeDb = {
    query: vi.fn(async (sql: string, params: any[] = []) => {
      if (sql.includes("to_regclass('content_infographic_jobs') AS jobs")) {
        return {
          rows: [
            {
              jobs: 'content_infographic_jobs',
              cache: 'content_model_job_cache',
              daily: 'content_model_job_daily',
              workers: 'dispatch_workers',
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes("to_regclass('content_infographic_jobs') AS name")) {
        return { rows: [{ name: 'content_infographic_jobs' }], rowCount: 1 };
      }
      if (sql.includes("to_regclass('dispatch_workers') AS workers")) {
        return { rows: [{ workers: workers.length ? 'dispatch_workers' : null }], rowCount: 1 };
      }
      if (sql.trimStart().startsWith('SELECT') && sql.includes('FROM dispatch_workers')) {
        return { rows: workers, rowCount: workers.length };
      }
      if (sql.includes('SELECT output FROM content_model_job_cache')) {
        const out = cache.get(params[1]);
        return { rows: out ? [{ output: out }] : [], rowCount: out ? 1 : 0 };
      }
      if (sql.includes("status = 'running' AND started_at < now()")) {
        const timedOut = jobs.filter((j) => j.status === 'running' && j.timedOut);
        return { rows: timedOut, rowCount: timedOut.length };
      }
      if (sql.includes('SELECT id::text, target_worker, preferred_worker, claimed_by')) {
        const hit = jobs.find(
          (j) => j.input_hash === params[1] && (j.status === 'queued' || j.status === 'running'),
        );
        return { rows: hit ? [hit] : [], rowCount: hit ? 1 : 0 };
      }
      if (sql.includes("settings->'contentLibraryModelJobs'->'infographic'")) {
        return { rows: [{ config: { enabled: true, dailyLimit: 5 } }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO content_model_job_daily')) {
        if (dailyCalls >= params[1]) return { rows: [], rowCount: 0 };
        dailyCalls++;
        return { rows: [{ calls: dailyCalls }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO content_infographic_jobs')) {
        const row = {
          id: jobId,
          workspace_id: params[0],
          line_key: params[1],
          actor_id: params[2],
          input_hash: params[3],
          revision: params[4],
          destination: params[5],
          system_prompt: params[6],
          user_prompt: params[7],
          status: 'queued',
          target_worker: params[8],
          preferred_worker: params[8],
          claimed_by: null,
          last_worker: null,
          attempts: 0,
          max_attempts: 3,
          next_retry_at: null,
          failed_workers: {},
          error_message: null,
          created_at: new Date(),
        };
        jobs.push(row);
        return { rows: [{ id: jobId }], rowCount: 1 };
      }
      if (sql.includes("WHERE workspace_id = $1\n            AND status = 'queued'")) {
        const now = Date.now();
        const ready = jobs.filter(
          (j) =>
            j.workspace_id === params[0] &&
            j.status === 'queued' &&
            (!j.next_retry_at || new Date(j.next_retry_at).getTime() <= now),
        );
        return { rows: ready, rowCount: ready.length };
      }
      if (sql.includes("SET status = 'running'") && sql.includes('claimed_by = $2')) {
        const hit = jobs.find((j) => j.workspace_id === params[0] && j.id === params[2] && j.status === 'queued');
        if (!hit) return { rows: [], rowCount: 0 };
        hit.status = 'running';
        hit.claimed_by = params[1];
        hit.target_worker = params[1];
        hit.last_worker = params[1];
        return { rows: [hit], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO content_model_job_cache')) {
        cache.set(params[1], params[2]);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("SET status = 'succeeded'")) {
        const hit = jobs.find((j) => j.id === params[1]);
        if (hit) {
          hit.status = 'succeeded';
          hit.error_message = null;
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("SET status = 'queued'") && sql.includes('claimed_by = NULL')) {
        const hit = jobs.find((j) => j.id === params[1]);
        if (hit) {
          hit.status = 'queued';
          hit.claimed_by = null;
          hit.timedOut = false;
          hit.attempts = params[2];
          if (params.length === 5) {
            hit.next_retry_at = new Date(Date.now() + 10_000);
            hit.failed_workers = JSON.parse(params[3]);
            hit.error_message = params[4];
          } else {
            const delayMs = Number(params[3]);
            hit.next_retry_at = new Date(Date.now() + delayMs);
            hit.failed_workers = JSON.parse(params[4]);
            hit.error_message = params[5];
          }
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("SET status = 'failed'")) {
        const hit = jobs.find((j) => j.id === params[1]);
        if (hit) {
          hit.status = 'failed';
          hit.attempts = params[2];
          hit.error_message = params.at(-1);
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('SELECT id::text, status, input_hash, destination')) {
        const hit = jobs.find((j) => j.id === params[1] && j.line_key === params[2] && j.actor_id === params[3]);
        return { rows: hit ? [hit] : [], rowCount: hit ? 1 : 0 };
      }
      return { rows: [], rowCount: 0 };
    }),
  };

  return {
    fakeDb,
    jobs,
    workers,
    withWs: (async (_ws: string, fn: any) => fn(fakeDb)) as any,
  };
}

describe('远程 Worker 信息图出图队列', () => {
  it('configuredRemoteInfographicWorker 默认路由到 volcano-beijing 与 Bella 网关，可显式覆盖或关闭', () => {
    const def = configuredRemoteInfographicWorker({});
    expect(def).toEqual({
      workerId: 'volcano-beijing',
      destination: 'https://bella-openapi.ke.com/v1/images/generations',
    });

    const custom = configuredRemoteInfographicWorker({
      CONTENT_INFOGRAPHIC_WORKER: 'local-mac',
      BELLA_BASE_URL: 'https://bella-openapi.ke.com/api/anthropic',
    });
    expect(custom).toEqual({
      workerId: 'local-mac',
      destination: 'https://bella-openapi.ke.com/v1/images/generations',
    });

    expect(configuredRemoteInfographicWorker({ CONTENT_INFOGRAPHIC_REMOTE: '0' })).toBeUndefined();
    expect(configuredRemoteInfographicWorker({ CONTENT_INFOGRAPHIC_REMOTE: 'false' })).toBeUndefined();
  });

  it('入队 → volcano-beijing 认领并调 Bella 渲染写缓存 → 状态查询返回图片', async () => {
    const ws = '00000000-0000-4000-8000-000000000001';
    const jobId = '11111111-1111-4111-8111-111111111111';
    const { jobs, withWs } = createInfographicMockDb(ws, jobId, [
      { worker: 'volcano-beijing', features: ['infographic'], free: 1 },
      { worker: 'local-mac', features: ['infographic'], free: 1 },
    ]);

    const queued = await enqueueRemoteInfographicJob(
      {
        workspaceId: ws,
        lineKey: 'route:demo',
        actorId: 'user-1',
        revision: 'rev-1',
        system: '请绘制信息图',
        prompt: '{"evidence":[]}',
        target: { workerId: 'volcano-beijing', destination: 'https://bella-openapi.ke.com/v1/images/generations' },
      },
      withWs,
    );
    expect(queued).toEqual({
      status: 'in_flight',
      jobId,
      destination: 'https://bella-openapi.ke.com/v1/images/generations',
      workerId: 'volcano-beijing',
    });

    // local-mac 在 volcano-beijing 健康在线时不抢占刚入队的任务
    const localRenderer: InfographicRenderer = {
      destination: 'https://bella-openapi.ke.com/v1/images/generations',
      render: vi.fn(async () => ({ mimeType: 'image/png', data: VALID_PNG })),
    };
    expect(
      await processNextRemoteInfographicJob({
      instance: 'registered',
        listWorkspaces: async () => [ws],
        withWorkspace: withWs,
        renderer: localRenderer,
        workerId: 'local-mac',
      }),
    ).toEqual({ processed: false });
    expect(localRenderer.render).not.toHaveBeenCalled();

    // volcano-beijing 认领并调 Bella Seedream 出图
    const work = await processNextRemoteInfographicJob({
      instance: 'registered',
      listWorkspaces: async () => [ws],
      withWorkspace: withWs,
      renderer: localRenderer,
      workerId: 'volcano-beijing',
    });
    expect(work).toEqual({ processed: true, jobId, status: 'succeeded' });
    expect(jobs[0].claimed_by).toBe('volcano-beijing');

    const done = await readRemoteInfographicJob(
      { workspaceId: ws, lineKey: 'route:demo', jobId, actorId: 'user-1' },
      withWs,
    );
    expect(done).toMatchObject({
      status: 'generated',
      jobId,
      image: { mimeType: 'image/png', data: VALID_PNG },
    });
  });

  it('volcano-beijing 瞬时失败后冷却并重试，由 local-mac 接管完成', async () => {
    const ws = '00000000-0000-4000-8000-000000000001';
    const jobId = '22222222-2222-4222-8222-222222222222';
    const { jobs, withWs } = createInfographicMockDb(ws, jobId, [
      { worker: 'volcano-beijing', features: ['infographic'], free: 1 },
      { worker: 'local-mac', features: ['infographic'], free: 1 },
    ]);

    await enqueueRemoteInfographicJob(
      {
        workspaceId: ws,
        lineKey: 'route:failover',
        actorId: 'user-1',
        revision: 'rev-2',
        system: '请绘制信息图',
        prompt: '{"evidence":[]}',
        target: { workerId: 'volcano-beijing', destination: 'https://bella-openapi.ke.com/v1/images/generations' },
      },
      withWs,
    );

    const failingRenderer: InfographicRenderer = {
      destination: 'https://bella-openapi.ke.com/v1/images/generations',
      render: vi.fn(async () => {
        throw Error('Bella 出图网关返回 HTTP 503');
      }),
    };
    const attempt1 = await processNextRemoteInfographicJob({
      instance: 'registered',
      listWorkspaces: async () => [ws],
      withWorkspace: withWs,
      renderer: failingRenderer,
      workerId: 'volcano-beijing',
    });
    expect(attempt1).toEqual({
      processed: true,
      jobId,
      status: 'retrying',
      error: 'Bella 出图网关返回 HTTP 503',
    });
    expect(jobs[0].status).toBe('queued');
    expect(jobs[0].attempts).toBe(1);
    expect(jobs[0].failed_workers).toHaveProperty('volcano-beijing');

    // 到重试时间点后，local-mac 接管成功（volcano-beijing 在冷却期内让位）
    jobs[0].next_retry_at = new Date(Date.now() - 1000);
    expect(
      await processNextRemoteInfographicJob({
      instance: 'registered',
        listWorkspaces: async () => [ws],
        withWorkspace: withWs,
        renderer: failingRenderer,
        workerId: 'volcano-beijing',
      }),
    ).toEqual({ processed: false });

    const okRenderer: InfographicRenderer = {
      destination: 'https://bella-openapi.ke.com/v1/images/generations',
      render: vi.fn(async () => ({ mimeType: 'image/png', data: VALID_PNG })),
    };
    const attempt2 = await processNextRemoteInfographicJob({
      instance: 'registered',
      listWorkspaces: async () => [ws],
      withWorkspace: withWs,
      renderer: okRenderer,
      workerId: 'local-mac',
    });
    expect(attempt2).toEqual({ processed: true, jobId, status: 'succeeded' });
    expect(jobs[0].claimed_by).toBe('local-mac');
    expect(jobs[0].preferred_worker).toBe('volcano-beijing');
  });

  it('volcano-beijing 离线时 local-mac 直接接管；确定性 HTTP 400 不重试直接失败', async () => {
    const ws = '00000000-0000-4000-8000-000000000001';
    const jobId = '33333333-3333-4333-8333-333333333333';
    const { jobs, withWs } = createInfographicMockDb(ws, jobId, [
      { worker: 'local-mac', features: ['infographic'], free: 1 },
    ]);

    await enqueueRemoteInfographicJob(
      {
        workspaceId: ws,
        lineKey: 'route:offline',
        actorId: 'user-1',
        revision: 'rev-3',
        system: '请绘制信息图',
        prompt: '{"evidence":[]}',
        target: { workerId: 'volcano-beijing', destination: 'https://bella-openapi.ke.com/v1/images/generations' },
      },
      withWs,
    );

    const badReqRenderer: InfographicRenderer = {
      destination: 'https://bella-openapi.ke.com/v1/images/generations',
      render: vi.fn(async () => {
        throw Error('Bella 出图网关返回 HTTP 400');
      }),
    };
    const res = await processNextRemoteInfographicJob({
      instance: 'registered',
      listWorkspaces: async () => [ws],
      withWorkspace: withWs,
      renderer: badReqRenderer,
      workerId: 'local-mac',
    });
    expect(res).toEqual({
      processed: true,
      jobId,
      status: 'failed',
      error: 'Bella 出图网关返回 HTTP 400',
    });
    expect(jobs[0].status).toBe('failed');
    expect(jobs[0].attempts).toBe(1);
  });

  it('运行超时任务先回收重排队，耗尽重试次数后标记 failed', async () => {
    const ws = '00000000-0000-4000-8000-000000000001';
    const jobId = '44444444-4444-4444-8444-444444444444';
    const { jobs, withWs } = createInfographicMockDb(ws, jobId, [
      { worker: 'local-mac', features: ['infographic'], free: 1 },
    ]);
    jobs.push({
      id: jobId,
      workspace_id: ws,
      input_hash: 'h',
      system_prompt: 's',
      user_prompt: 'u',
      status: 'running',
      claimed_by: 'volcano-beijing',
      target_worker: 'volcano-beijing',
      preferred_worker: 'volcano-beijing',
      attempts: 1,
      max_attempts: 3,
      timedOut: true,
      failed_workers: {},
    });

    const okRenderer: InfographicRenderer = {
      destination: 'https://bella-openapi.ke.com/v1/images/generations',
      render: vi.fn(async () => ({ mimeType: 'image/png', data: VALID_PNG })),
    };
    // 第一次回收变为 queued（next_retry_at=+10s），下一次过期即失败达到上限则 failed
    await processNextRemoteInfographicJob({
      instance: 'registered',
      listWorkspaces: async () => [ws],
      withWorkspace: withWs,
      renderer: okRenderer,
      workerId: 'local-mac',
    });
    expect(jobs[0].status).toBe('queued');
    expect(jobs[0].attempts).toBe(2);

    // 若再次运行并超时（attempts=2 -> 3 == max_attempts=3），则直接 failed
    jobs[0].status = 'running';
    jobs[0].timedOut = true;
    jobs[0].claimed_by = 'local-mac';
    await processNextRemoteInfographicJob({
      instance: 'registered',
      listWorkspaces: async () => [ws],
      withWorkspace: withWs,
      renderer: okRenderer,
      workerId: 'local-mac',
    });
    expect(jobs[0].status).toBe('failed');
    expect(jobs[0].attempts).toBe(3);
  });
});
