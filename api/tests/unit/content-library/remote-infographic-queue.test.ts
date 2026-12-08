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

describe('远程 Worker 信息图出图队列', () => {
  it('configuredRemoteInfographicWorker 默认路由到 laptop-worker 与 Bella 网关，可显式关闭', () => {
    const def = configuredRemoteInfographicWorker({});
    expect(def).toEqual({
      workerId: 'laptop-worker',
      destination: 'https://bella-openapi.ke.com/v1/images/generations',
    });

    const custom = configuredRemoteInfographicWorker({
      CONTENT_INFOGRAPHIC_WORKER: 'macbook-pro',
      BELLA_BASE_URL: 'https://bella-openapi.ke.com/api/anthropic',
    });
    expect(custom).toEqual({
      workerId: 'macbook-pro',
      destination: 'https://bella-openapi.ke.com/v1/images/generations',
    });

    expect(configuredRemoteInfographicWorker({ CONTENT_INFOGRAPHIC_REMOTE: '0' })).toBeUndefined();
    expect(configuredRemoteInfographicWorker({ CONTENT_INFOGRAPHIC_REMOTE: 'false' })).toBeUndefined();
  });

  it('入队 → 远程 Worker 认领并调 Bella 渲染写缓存 → 状态查询返回图片', async () => {
    const ws = '00000000-0000-4000-8000-000000000001';
    const jobId = '11111111-1111-4111-8111-111111111111';
    const cache = new Map<string, string>();
    const jobs: Array<any> = [];
    let dailyCalls = 0;

    const fakeDb = {
      query: vi.fn(async (sql: string, params: any[] = []) => {
        if (sql.includes("to_regclass('content_infographic_jobs') AS jobs")) {
          return { rows: [{ jobs: 'content_infographic_jobs', cache: 'content_model_job_cache', daily: 'content_model_job_daily' }], rowCount: 1 };
        }
        if (sql.includes("to_regclass('content_infographic_jobs') AS name")) {
          return { rows: [{ name: 'content_infographic_jobs' }], rowCount: 1 };
        }
        if (sql.includes('SELECT output FROM content_model_job_cache')) {
          const out = cache.get(params[1]);
          return { rows: out ? [{ output: out }] : [], rowCount: out ? 1 : 0 };
        }
        if (sql.includes('SET status = \'failed\'')) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes('SELECT id::text, target_worker, claimed_by')) {
          const hit = jobs.find((j) => j.input_hash === params[1] && (j.status === 'queued' || j.status === 'running'));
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
            claimed_by: null,
            error_message: null,
          };
          jobs.push(row);
          return { rows: [{ id: jobId }], rowCount: 1 };
        }
        if (sql.includes("SET status = 'running', claimed_by")) {
          const hit = jobs.find(
            (j) =>
              j.workspace_id === params[0] &&
              j.status === 'queued' &&
              (!j.target_worker || j.target_worker === params[1]),
          );
          if (!hit) return { rows: [], rowCount: 0 };
          hit.status = 'running';
          hit.claimed_by = params[1];
          return { rows: [hit], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO content_model_job_cache')) {
          cache.set(params[1], params[2]);
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes("SET status = 'succeeded'")) {
          const hit = jobs.find((j) => j.id === params[1]);
          if (hit) hit.status = 'succeeded';
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes('SELECT id::text, status, input_hash, destination')) {
          const hit = jobs.find((j) => j.id === params[1] && j.line_key === params[2] && j.actor_id === params[3]);
          return { rows: hit ? [hit] : [], rowCount: hit ? 1 : 0 };
        }
        return { rows: [], rowCount: 0 };
      }),
    };
    const withWs = (async (_ws: string, fn: any) => fn(fakeDb)) as any;

    const queued = await enqueueRemoteInfographicJob(
      {
        workspaceId: ws,
        lineKey: 'route:demo',
        actorId: 'user-1',
        revision: 'rev-1',
        system: '请绘制信息图',
        prompt: '{"evidence":[]}',
        target: { workerId: 'laptop-worker', destination: 'https://bella-openapi.ke.com/v1/images/generations' },
      },
      withWs,
    );
    expect(queued).toEqual({
      status: 'in_flight',
      jobId,
      destination: 'https://bella-openapi.ke.com/v1/images/generations',
      workerId: 'laptop-worker',
    });

    // 轮询尚在队列中
    const pending = await readRemoteInfographicJob(
      { workspaceId: ws, lineKey: 'route:demo', jobId, actorId: 'user-1' },
      withWs,
    );
    expect(pending?.status).toBe('in_flight');

    // laptop-worker 认领并调 Bella Seedream 出图
    const renderer: InfographicRenderer = {
      destination: 'https://bella-openapi.ke.com/v1/images/generations',
      render: vi.fn(async () => ({ mimeType: 'image/png', data: VALID_PNG })),
    };
    const work = await processNextRemoteInfographicJob({
      listWorkspaces: async () => [ws],
      withWorkspace: withWs,
      renderer,
      workerId: 'laptop-worker',
    });
    expect(work).toEqual({ processed: true, jobId, status: 'succeeded' });
    expect(renderer.render).toHaveBeenCalledTimes(1);

    // 轮询命中缓存返回图片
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
});
