import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { DOCUMENT_CONSUMER } from '../documents/consumer.js';
import type { DatabaseAdapter } from '../types.js';

export const runTasks = ['archive_import', 'storyline_rebuild', 'quality_check', 'self_heal', 'storyline_reorg'] as const;
type Task = (typeof runTasks)[number];
type Counts = Record<string, number>;
type Transaction = <T>(ws: string, fn: (db: DatabaseAdapter) => Promise<T>) => Promise<T>;

/** Commit the start before work and the result after the business transaction settles. */
export async function recordRun<T>(
  ws: string,
  task: Task,
  work: () => Promise<T>,
  summarize: (value: T) => Counts,
  tx: Transaction = withWorkspaceTx,
) {
  const id = await tx(ws, async (db) => {
    if (!(await db.query("SELECT to_regclass('content_pipeline_runs') AS journal")).rows[0]?.journal)
      return null;
    return (
      await db.query('INSERT INTO content_pipeline_runs(workspace_id,task) VALUES($1,$2) RETURNING id', [
        ws,
        task,
      ])
    ).rows[0].id as string;
  });
  if (!id) return work();
  async function finish(status: string, counts: Counts) {
    await tx(ws, (db) =>
      db.query(
        "UPDATE content_pipeline_runs SET status=$3,finished_at=clock_timestamp(),counts=$4 WHERE workspace_id=$1 AND id=$2 AND status='running'",
        [ws, id, status, counts],
      ),
    );
  }
  let result: T;
  try {
    result = await work();
  } catch (error) {
    try {
      await finish('failed', {});
    } catch (journalError) {
      console.error(
        '[content-library] failed to close run',
        id,
        journalError instanceof Error ? journalError.name : 'database error',
      );
    }
    throw error;
  }
  const counts = summarize(result);
  await finish(counts.errors ? 'partial' : 'succeeded', counts);
  return result;
}

export async function readRuns(
  db: DatabaseAdapter,
  ws: string,
  q: { days: number; limit: number; offset: number; task?: Task; status?: string },
) {
  const tables = (
    await db.query(`SELECT to_regclass('content_pipeline_runs') AS journal,to_regclass('content_qc_daily') AS qc,
    to_regclass('kernel_outbox_consumed') AS receipts, to_regclass('kernel_outbox') AS outbox`)
  ).rows[0];
  const filter = `workspace_id=$1 AND started_at >= now()-make_interval(days=>$2)
    AND ($3::text IS NULL OR task=$3) AND ($4::text IS NULL OR status=$4)`;
  const params = [ws, q.days, q.task ?? null, q.status ?? null];
  const fields = 'id,task,status,started_at AS "startedAt",finished_at AS "finishedAt",counts';
  const latest = tables.journal
    ? (
        await db.query(
          `SELECT DISTINCT ON(task) ${fields} FROM content_pipeline_runs
    WHERE workspace_id=$1 AND started_at>=now()-make_interval(days=>$2) ORDER BY task,started_at DESC,id DESC`,
          [ws, q.days],
        )
      ).rows
    : [];
  const total = tables.journal
    ? (await db.query('SELECT count(*)::int AS total FROM content_pipeline_runs WHERE ' + filter, params))
        .rows[0].total
    : 0;
  const runs = total
    ? (
        await db.query(
          `SELECT ${fields}
    FROM content_pipeline_runs WHERE ${filter} ORDER BY started_at DESC,id DESC LIMIT $5 OFFSET $6`,
          [...params, q.limit, q.offset],
        )
      ).rows
    : [];
  const daily = tables.qc
    ? (
        await db.query(
          `SELECT day::text,status,overall,computed_at AS "computedAt" FROM content_qc_daily
    WHERE workspace_id=$1 AND computed_at BETWEEN now()-make_interval(days=>$2) AND now() ORDER BY day DESC`,
          [ws, q.days],
        )
      ).rows
    : [];
  const receipts =
    tables.receipts && tables.outbox
      ? (
          await db.query(
            `SELECT count(*)::int AS count,max(r.consumed_at) AS latest
    FROM kernel_outbox_consumed r JOIN kernel_outbox o ON (o.workspace_id,o.id)=(r.workspace_id,r.event_id)
    WHERE r.workspace_id=$1 AND r.consumer=$3 AND o.type='doc.ingested' AND r.consumed_at BETWEEN now()-make_interval(days=>$2) AND now()
    HAVING count(*)>0`,
            [ws, q.days, DOCUMENT_CONSUMER],
          )
        ).rows
      : [];
  return { tracking: !!tables.journal, runs, total, latest, daily, receipts };
}
