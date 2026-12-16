// api/src/modules/content-library/infographics/remoteQueue.ts
// 远程 Worker（默认 volcano-beijing，local-mac 备援）Bella Seedream 信息图出图入队与状态查询
import { beijing } from '../../../kernel/operations/dispatchPolicy.js';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { contentModelJobInputHash } from '../model/jobs.js';
import {
  DEFAULT_BELLA_GATEWAY,
  readRaster,
  type InfographicRenderer,
  type RasterImage,
} from './renderer.js';
import {
  processNextRemoteInfographicJob as processNextWithTx,
  reclaimTimedOutInfographicJobs,
  startRemoteInfographicWorker as startWithTx,
  type InfographicWorkspaceTx,
  type ProcessInfographicResult,
} from './remoteWorker.js';

export interface RemoteInfographicWorkerTarget {
  workerId: string;
  destination: string;
}

export function configuredRemoteInfographicWorker(
  env: NodeJS.ProcessEnv = process.env,
): RemoteInfographicWorkerTarget | undefined {
  const flag = env.CONTENT_INFOGRAPHIC_REMOTE?.trim().toLowerCase();
  if (flag === '0' || flag === 'false') return undefined;
  const workerId = (env.CONTENT_INFOGRAPHIC_WORKER || beijing).trim();
  if (!workerId) return undefined;
  const base = (env.BELLA_BASE_URL || env.BELLA_API_BASE_URL || DEFAULT_BELLA_GATEWAY).trim().replace(/\/+$/, '');
  const cleanBase = base.replace(/\/api\/anthropic\/?$/i, '').replace(/\/v1\/?$/i, '');
  return {
    workerId,
    destination: `${cleanBase}/v1/images/generations`,
  };
}

export interface EnqueueRemoteInfographicInput {
  workspaceId: string;
  lineKey: string;
  actorId: string;
  revision: string;
  system: string;
  prompt: string;
  target: RemoteInfographicWorkerTarget;
}

export type EnqueueRemoteInfographicResult =
  | { status: 'cached'; image: RasterImage; destination: string }
  | { status: 'in_flight'; jobId: string; destination: string; workerId: string }
  | { status: 'limited'; destination: string }
  | { status: 'disabled'; destination: string }
  | { status: 'unconfigured' };

export async function enqueueRemoteInfographicJob(
  input: EnqueueRemoteInfographicInput,
  withWorkspace: typeof withWorkspaceTx = withWorkspaceTx,
): Promise<EnqueueRemoteInfographicResult> {
  const hash = contentModelJobInputHash({
    revision: input.revision,
    system: input.system,
    prompt: input.prompt,
  });

  return withWorkspace(input.workspaceId, async (db) => {
    const tables = await db.query(
      "SELECT to_regclass('content_infographic_jobs') AS jobs, to_regclass('content_model_job_cache') AS cache, to_regclass('content_model_job_daily') AS daily",
    );
    if (!tables.rows[0]?.jobs || !tables.rows[0]?.cache || !tables.rows[0]?.daily) {
      return { status: 'unconfigured' as const };
    }

    const cached = await db.query(
      "SELECT output FROM content_model_job_cache WHERE workspace_id = $1 AND job = 'infographic' AND input_hash = $2",
      [input.workspaceId, hash],
    );
    if (cached.rowCount) {
      return {
        status: 'cached' as const,
        image: readRaster(JSON.parse(cached.rows[0].output)),
        destination: input.target.destination,
      };
    }

    // 回收超过 5 分钟无回执的僵死 running 任务：未耗尽重试次数则重新入队并冷却超时节点，否则标记 failed
    await reclaimTimedOutInfographicJobs(db, input.workspaceId);

    const active = await db.query(
      `SELECT id::text, target_worker, preferred_worker, claimed_by
         FROM content_infographic_jobs
        WHERE workspace_id = $1 AND input_hash = $2 AND status IN ('queued', 'running')
        LIMIT 1`,
      [input.workspaceId, hash],
    );
    if (active.rowCount) {
      const row = active.rows[0];
      return {
        status: 'in_flight' as const,
        jobId: row.id as string,
        destination: input.target.destination,
        workerId: (row.claimed_by || row.target_worker || row.preferred_worker || input.target.workerId) as string,
      };
    }

    const policy = await db.query(
      "SELECT settings->'contentLibraryModelJobs'->'infographic' AS config FROM workspaces WHERE id = $1",
      [input.workspaceId],
    );
    const config = policy.rows[0]?.config;
    const limit = config?.dailyLimit;
    if (config?.enabled !== true || !Number.isSafeInteger(limit) || limit < 0 || limit > 2147483647) {
      await db.query(
        `INSERT INTO content_model_job_daily(workspace_id, job, denied) VALUES ($1, 'infographic', 1)
         ON CONFLICT (workspace_id, job, day) DO UPDATE SET denied = content_model_job_daily.denied + 1`,
        [input.workspaceId],
      );
      return { status: 'disabled' as const, destination: input.target.destination };
    }

    const reserved = await db.query(
      `INSERT INTO content_model_job_daily(workspace_id, job, calls)
       SELECT $1, 'infographic', 1 WHERE $2::int > 0
       ON CONFLICT (workspace_id, job, day) DO UPDATE SET calls = content_model_job_daily.calls + 1
       WHERE content_model_job_daily.calls < $2 RETURNING calls`,
      [input.workspaceId, limit],
    );
    if (!reserved.rowCount) {
      await db.query(
        `INSERT INTO content_model_job_daily(workspace_id, job, denied) VALUES ($1, 'infographic', 1)
         ON CONFLICT (workspace_id, job, day) DO UPDATE SET denied = content_model_job_daily.denied + 1`,
        [input.workspaceId],
      );
      return { status: 'limited' as const, destination: input.target.destination };
    }

    const inserted = await db.query(
      `INSERT INTO content_infographic_jobs (
         workspace_id, line_key, actor_id, input_hash, revision, destination,
         system_prompt, user_prompt, status, target_worker, preferred_worker
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'queued', $9, $9)
       RETURNING id::text`,
      [
        input.workspaceId,
        input.lineKey,
        input.actorId,
        hash,
        input.revision,
        input.target.destination,
        input.system,
        input.prompt,
        input.target.workerId,
      ],
    );

    return {
      status: 'in_flight' as const,
      jobId: inserted.rows[0].id as string,
      destination: input.target.destination,
      workerId: input.target.workerId,
    };
  });
}

export type RemoteInfographicPollResult =
  | { status: 'in_flight'; jobId: string; destination: string; workerId: string | null }
  | { status: 'generated'; jobId: string; destination: string; image: RasterImage }
  | { status: 'failed'; jobId: string; destination: string; error: string };

export async function readRemoteInfographicJob(
  params: { workspaceId: string; lineKey: string; jobId: string; actorId: string },
  withWorkspace: typeof withWorkspaceTx = withWorkspaceTx,
): Promise<RemoteInfographicPollResult | undefined> {
  return withWorkspace(params.workspaceId, async (db) => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const exists = await db.query("SELECT to_regclass('content_infographic_jobs') AS name");
    if (!exists.rows[0]?.name) return undefined;

    const r = await db.query(
      `SELECT id::text, status, input_hash, destination, target_worker, preferred_worker, claimed_by, error_message
         FROM content_infographic_jobs
        WHERE workspace_id = $1 AND id = $2::uuid AND line_key = $3 AND actor_id = $4`,
      [params.workspaceId, params.jobId, params.lineKey, params.actorId],
    );
    if (!r.rowCount) return undefined;
    const row = r.rows[0] as {
      id: string;
      status: 'queued' | 'running' | 'succeeded' | 'failed';
      input_hash: string;
      destination: string;
      target_worker: string | null;
      preferred_worker: string | null;
      claimed_by: string | null;
      error_message: string | null;
    };

    if (row.status === 'queued' || row.status === 'running') {
      return {
        status: 'in_flight',
        jobId: row.id,
        destination: row.destination,
        workerId: row.claimed_by ?? row.target_worker ?? row.preferred_worker,
      };
    }
    if (row.status === 'failed') {
      return {
        status: 'failed',
        jobId: row.id,
        destination: row.destination,
        error: row.error_message || '远程出图失败',
      };
    }

    const cached = await db.query(
      "SELECT output FROM content_model_job_cache WHERE workspace_id = $1 AND job = 'infographic' AND input_hash = $2",
      [params.workspaceId, row.input_hash],
    );
    if (!cached.rowCount) {
      return {
        status: 'failed',
        jobId: row.id,
        destination: row.destination,
        error: '远程出图缓存缺失，请重试',
      };
    }
    return {
      status: 'generated',
      jobId: row.id,
      destination: row.destination,
      image: readRaster(JSON.parse(cached.rows[0].output)),
    };
  });
}

export async function processNextRemoteInfographicJob(deps: {
  listWorkspaces: () => Promise<string[]>;
  withWorkspace?: InfographicWorkspaceTx;
  instance?: string;
  renderer: InfographicRenderer;
  workerId: string;
  maxAttempts?: number;
  log?: (msg: string) => void;
}): Promise<ProcessInfographicResult> {
  return processNextWithTx({
    ...deps,
    withWorkspace: deps.withWorkspace ?? (withWorkspaceTx as unknown as InfographicWorkspaceTx),
  });
}

export function startRemoteInfographicWorker(opts: {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>;
  workerId: string;
  withWorkspaceTx?: InfographicWorkspaceTx;
  dispatch?: import('../../../kernel/operations/dispatch.js').Dispatch;
  pollMs?: number;
  log?: (msg: string) => void;
}) {
  return startWithTx({
    ...opts,
    withWorkspaceTx: opts.withWorkspaceTx ?? (withWorkspaceTx as unknown as InfographicWorkspaceTx),
  });
}
