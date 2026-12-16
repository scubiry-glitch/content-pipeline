// Only immutable terminal runs have per-task timing. A dispatch_tasks row is a mutable
// workspace lease and must never be counted as 24h task history.
export async function workerMetrics(db:{query(sql:string,args:unknown[]):Promise<{rows:unknown[]}>},ws:string) {
  const result=await db.query(`
    WITH jobs AS (
      SELECT target_worker AS worker, preferred_worker AS preferred,
             created_at, started_at, finished_at, state AS outcome
        FROM mn_runs WHERE workspace_id=$1 AND module IN ('mn','ceo')
         AND state IN ('succeeded','failed') AND finished_at>=now()-interval '24 hours'
      UNION ALL
      SELECT claimed_by, preferred_worker, created_at, started_at, finished_at, status
        FROM content_infographic_jobs WHERE workspace_id=$1
         AND status IN ('succeeded','failed') AND finished_at>=now()-interval '24 hours'
    )
    SELECT worker, count(*)::int AS total,
           count(*) FILTER (WHERE outcome='succeeded')::int AS succeeded,
           round(avg(extract(epoch FROM started_at-created_at)) FILTER (WHERE started_at>=created_at),1)::float AS "waitSec",
           round(avg(extract(epoch FROM finished_at-started_at)) FILTER (WHERE finished_at>=started_at),1)::float AS "runSec",
           count(*) FILTER (WHERE preferred IS NOT NULL AND worker<>preferred
             AND NOT (worker='volcano-beijing' AND preferred='cloud-worker-14'))::int AS takeovers
      FROM jobs WHERE worker IS NOT NULL AND started_at IS NOT NULL GROUP BY worker`,[ws]);
  return result.rows;
}
