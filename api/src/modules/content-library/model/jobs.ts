import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { getClient } from '../../../db/connection.js';
import type { LLMAdapter, LLMOptions } from '../types.js';
import { contentModelRouteIdentity, routerLlm } from './provider.js';

export type ModelJob = 'summary' | 'semantic_score' | 'self_heal' | 'causality' | 'discussion_analysis'
  | 'infographic' | 'weekly_rebuild' | 'topic_candidates' | 'daily_focus';

export interface ModelJobInput {
  workspaceId: string;
  job: ModelJob;
  revision: string;
  system: string;
  prompt: string;
  options?: LLMOptions;
}

export type ModelJobResult =
  | { status: 'generated'; calls: 1; output: string }
  | { status: 'cached'; calls: 0; output: string }
  | { status: 'disabled' | 'limited' | 'in_flight'; calls: 0 }
  | { status: 'failed'; calls: 1; error: string };

interface Dependencies {
  connect?: () => Promise<PoolClient>;
  provider?: LLMAdapter;
  validate?: (output: string) => void;
}

export function contentModelJobInputHash(
  { revision, system, prompt, options }: Pick<ModelJobInput, 'revision' | 'system' | 'prompt' | 'options'>,
  route: unknown = null,
) {
  const inputs = [revision, system, prompt, route, options?.model, options?.temperature, options?.maxTokens, options?.responseFormat];
  return createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
}

function inputHash(input: ModelJobInput, provider: LLMAdapter) {
  const route = provider === routerLlm ? contentModelRouteIdentity() : null;
  return contentModelJobInputHash(input, route);
}

const lookupCache = 'SELECT output FROM content_model_job_cache WHERE workspace_id = $1 AND job = $2 AND input_hash = $3';

/** Read the exact generation input without admission, quota updates, or a provider call. */
export async function readContentModelJobOutput(
  db: { query(sql: string, params?: any[]): Promise<{ rows: any[] }> }, input: ModelJobInput, provider: LLMAdapter = routerLlm,
): Promise<string | undefined> {
  const installed = await db.query("SELECT to_regclass('content_model_job_cache') AS name");
  if (!installed.rows[0].name) return undefined;
  const result = await db.query(lookupCache, [input.workspaceId, input.job, inputHash(input, provider)]);
  return result.rows[0]?.output;
}

/**
 * The session lock survives the reservation commit. The model runs outside a SQL transaction.
 * Disconnecting releases the lock, while the durable reservation still counts the attempted call.
 */
export async function runContentModelJob(input: ModelJobInput, deps: Dependencies = {}): Promise<ModelJobResult> {
  const { workspaceId, job } = input;
  const provider = deps.provider ?? routerLlm;
  const client = await (deps.connect ?? getClient)();
  let hash = '';
  let lockKey = '';
  let locked = false;
  let destroy = false;

  async function transaction<T>(work: () => Promise<T>) {
    await client.query('BEGIN');
    try {
      await client.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceId]);
      const result = await work();
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { destroy = true; }
      throw error;
    }
  }

  async function deny() {
    await client.query(
      `INSERT INTO content_model_job_daily(workspace_id, job, denied) VALUES ($1, $2, 1)
       ON CONFLICT (workspace_id, job, day) DO UPDATE SET denied = content_model_job_daily.denied + 1`,
      [workspaceId, job],
    );
  }

  try {
    const admission = await transaction(async (): Promise<ModelJobResult | undefined> => {
      const policy = await client.query(
        `SELECT settings->'contentLibraryModelJobs'->$2::text AS config FROM workspaces WHERE id = $1`,
        [workspaceId, job],
      );
      if (!policy.rows.length) throw new Error('Unknown model job workspace');
      const config = policy.rows[0].config;
      const limit = config?.dailyLimit;
      if (config?.enabled !== true || !Number.isSafeInteger(limit) || limit < 0 || limit > 2147483647) {
        // An installation awaiting migration 023 must still be able to serve disabled tasks.
        const ledger = await client.query("SELECT to_regclass('content_model_job_daily') AS name");
        if (ledger.rows[0].name) await deny();
        return { status: 'disabled', calls: 0 };
      }

      hash = inputHash(input, provider);
      lockKey = JSON.stringify(['content-model', workspaceId, job, hash]);
      const lock = await client.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok', [lockKey]);
      locked = lock.rows[0].ok;
      if (!locked) {
        await deny();
        return { status: 'in_flight', calls: 0 };
      }

      const cached = await client.query(
        lookupCache,
        [workspaceId, job, hash],
      );
      if (cached.rowCount) return { status: 'cached', calls: 0, output: cached.rows[0].output };

      const reserved = await client.query(
        `INSERT INTO content_model_job_daily(workspace_id, job, calls)
         SELECT $1, $2, 1 WHERE $3::int > 0
         ON CONFLICT (workspace_id, job, day) DO UPDATE SET calls = content_model_job_daily.calls + 1
         WHERE content_model_job_daily.calls < $3 RETURNING calls`,
        [workspaceId, job, limit],
      );
      if (!reserved.rowCount) {
        await deny();
        return { status: 'limited', calls: 0 };
      }
    });
    if (admission) return admission;

    let output: string;
    try {
      output = await provider.completeWithSystem(input.system, input.prompt, { ...input.options, allowFallback: false });
      if (input.options?.responseFormat === 'json') {
        const fenced = output.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
        if (fenced) output = fenced[1].trim();
      }
      if (deps.validate) deps.validate(output);
      else if (input.options?.responseFormat === 'json') JSON.parse(output);
    } catch (error) {
      return { status: 'failed', calls: 1, error: error instanceof Error ? error.message : 'Model job failed' };
    }
    await transaction(async () => {
      await client.query(
        `INSERT INTO content_model_job_cache(workspace_id, job, input_hash, output) VALUES ($1, $2, $3, $4)`,
        [workspaceId, job, hash, output],
      );
    });
    return { status: 'generated', calls: 1, output };
  } finally {
    if (locked && !destroy) {
      try { await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [lockKey]); }
      catch { destroy = true; }
    }
    client.release(destroy);
  }
}
