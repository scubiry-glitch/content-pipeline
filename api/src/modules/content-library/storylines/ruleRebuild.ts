import { recordRun } from '../operations/runs.js';
import type { PoolClient } from 'pg';
import { prepareAggregation, writeAggregationEvidence } from './aggregationRepository.js';
import { getClient } from '../../../db/connection.js';
import { ingestTopicLineage } from './repository.js';
import { loadRoutingInputs } from './routingInputs.js';
import { planSubjectRoutes, routeLineInput } from './ruleRouting.js';

/** Each invocation owns its PG session from lock acquisition through commit and unlock. */
export async function rebuildRuleStorylines(workspaceId: string, scopeId: string | null, full = false) {
  return recordRun(workspaceId, 'storyline_rebuild', () => rebuildLocked(workspaceId, scopeId, full),
    ({ changedSubjects, skippedSubjects, linesWritten, membersWritten, hashesWritten }) =>
      ({ changedSubjects, skippedSubjects, linesWritten, membersWritten, hashesWritten }));
}

async function rebuildLocked(workspaceId: string, scopeId: string | null, full: boolean) {
  const db = await getClient();
  let discard = true;
  try {
    // Cast once so alternate UUID spellings use the same lock. The existing storyline key reserves the zero UUID.
    const identity = await db.query<{ ws: string; scope: string | null }>('SELECT $1::uuid AS ws, $2::uuid AS scope', [workspaceId, scopeId]);
    const { ws, scope } = identity.rows[0];
    if (!ws || scope === '00000000-0000-0000-0000-000000000000') throw new Error('Invalid workspace or reserved scope UUID');
    const key = JSON.stringify(['storyline-rules', ws, scope]);
    await db.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [key]);
    // Acquire the session lock before BEGIN so a waiting rebuild sees its predecessor's fingerprints.
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    const result = await rebuildTransaction(db, ws, scope, full);
    await db.query('COMMIT');
    await db.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [key]);
    discard = false;
    return result;
  } finally {
    // Closing on failure rolls back an open transaction and releases session locks, including on network errors.
    db.release(discard);
  }
}

async function rebuildTransaction(db: PoolClient, workspaceId: string, scopeId: string | null, full: boolean) {
  await db.query("SELECT set_config('app.workspace_id',$1,true)", [workspaceId]);
  const stored = await db.query<{ subject_id: string; input_hash: string }>(
    'SELECT subject_id,input_hash FROM content_storyline_subject_hashes WHERE workspace_id=$1 AND scope_id IS NOT DISTINCT FROM $2::uuid',
    [workspaceId, scopeId]);
  const previous = new Map(stored.rows.map(row => [row.subject_id, full ? '' : row.input_hash]));
  const inputs = await loadRoutingInputs(db, workspaceId, scopeId);
  const { rules, candidates, gate } = inputs;
  const { changed, skipped } = planSubjectRoutes(rules, candidates, previous);
  const totals = { changedSubjects: changed.length, skippedSubjects: skipped.length, linesWritten: 0, membersWritten: 0, hashesWritten: 0 };
  for (const subject of changed) {
    const written = await ingestTopicLineage(db, { workspaceId, scopeId, topics: subject.lines.map(routeLineInput) });
    totals.linesWritten += written.upserted;
    totals.membersWritten += written.membersWritten;
    const hash = await db.query(`INSERT INTO content_storyline_subject_hashes(workspace_id,scope_id,subject_id,input_hash)
      VALUES ($1,$2,$3,$4) ON CONFLICT (workspace_id,scope_id,subject_id) DO UPDATE SET input_hash=EXCLUDED.input_hash
      WHERE content_storyline_subject_hashes.input_hash <> EXCLUDED.input_hash`,
    [workspaceId, scopeId, subject.subjectId, subject.hash]);
    totals.hashesWritten += hash.rowCount ?? 0;
  }
  const prepared = await prepareAggregation(db, workspaceId, scopeId, { rules, candidates, profiles: inputs.profiles, subjectOrigins: inputs.subjectOrigins }, []);
  const aggregation = await writeAggregationEvidence(db, workspaceId, scopeId, prepared);
  return { ...totals, aggregation, gate: { enabled: gate.enabled, kept: gate.kept, excluded: gate.excluded.length } };
}
