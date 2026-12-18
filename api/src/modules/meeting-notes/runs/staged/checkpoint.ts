import { stagedOwnerFilter } from './runOwner.js';
import { createHash } from 'node:crypto';

type Db = {query(sql: string, args: any[]): Promise<{rows: any[]}>};
export type StageCheckpoint = NonNullable<ReturnType<typeof stageCheckpoint>>;

// Store only validated structures, isolated from metadata returned by the run APIs.
// Cache misses, an older schema and version changes all fall back to normal execution.
export function stageCheckpoint(db: Db, workspace: string | null, run: string, revision: string) {
  if (!workspace) return;
  const owner = stagedOwnerFilter(5);
  const key = (step: string) => createHash('sha256').update('g1-v1:' + revision + ':' + step).digest('hex');
  return {
    async get<T>(step: string): Promise<T | undefined> {
      try {
        const r = await db.query(`SELECT stage_cache -> ($3::text) AS result FROM mn_runs
          WHERE workspace_id=$1 AND id=$2 AND state='running'`, [workspace,run,key(step)]);
        return r.rows[0]?.result ?? undefined;
      } catch { return undefined; }
    },
    async put(step: string, value: unknown) {
      try {
        await db.query(`UPDATE mn_runs SET stage_cache=coalesce(stage_cache,'{}'::jsonb) ||
          jsonb_build_object($3::text,$4::jsonb) WHERE workspace_id=$1 AND id=$2 AND state='running' ${owner.sql}`,
          [workspace,run,key(step),JSON.stringify(value),...owner.args]);
      } catch { return false; }
    },
  };
}
