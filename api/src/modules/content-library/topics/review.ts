import { decideEntry, confirmProposedMounts, resolveTopicEntries } from '../../../kernel/registry/index.js';
import type { StorylineQueryClient as Db } from '../storylines/repository.js';

export async function topicAssignmentsReady(db: Db) {
  return (
    (await db.query("SELECT to_regclass('content_question_topics') IS NOT NULL AS ready")).rows[0].ready ===
    true
  );
}
export async function hasScope(db: Db, ws: string, scope: string) {
  return (
    (await db.query('SELECT 1 FROM mn_scopes WHERE workspace_id=$1 AND id=$2', [ws, scope])).rows.length === 1
  );
}
// Serializes admission and human review across scopes, including the workspace-wide daily cap.
export async function lockTopics(db: Db, ws: string) {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('question-topic:'||$1,0))", [ws]);
}
export async function reviewTopics(db: Db, ws: string, scope: string | null) {
  if (scope && !(await hasScope(db, ws, scope))) return;
  if (!(await topicAssignmentsReady(db))) return { available: false, items: [] };
  const pending = await db.query(
    `SELECT a.topic_id AS "topicId",a.scope_id AS "scopeId",s.name AS "scopeName",n.name,n.state,
 jsonb_agg(jsonb_build_object('id',q.id,'text',q.text,'origin',a.origin) ORDER BY q.id) AS questions
 FROM content_question_topics a JOIN mn_scopes s ON s.workspace_id=a.workspace_id AND s.id=a.scope_id
 JOIN v_question_ledger q ON q.workspace_id=a.workspace_id AND q.id=a.question_id AND a.scope_id=ANY(q.scope_ids)
 JOIN kernel_registry_entries n ON n.id=a.topic_id AND (n.workspace_id=a.workspace_id OR n.workspace_id IN(SELECT id FROM _shared_workspace_ids))
 WHERE a.workspace_id=$1 AND ($2::uuid IS NULL OR a.scope_id=$2) AND a.state='proposed' AND n.state IN ('confirmed','candidate','merged')
 GROUP BY a.scope_id,s.name,a.topic_id,n.name,n.state ORDER BY s.name,n.name,a.scope_id,a.topic_id`,
    [ws, scope],
  );
  if (!pending.rows.length) return { available: true, items: [] };
  const identities = await resolveTopicEntries(
    db,
    ws,
    pending.rows.map((r) => r.topicId),
  );
  const resolved = new Map(identities.map((i) => [i.origin, i]));
  const axes = await db.query(
    `SELECT m.topic_id AS topic,m.state,n.id,n.name,n.axis FROM kernel_registry_mounts m
 JOIN kernel_registry_entries n ON n.id=m.node_id AND n.kind='axis' AND n.state='confirmed'
 WHERE m.workspace_id=$1 AND (n.workspace_id=$1 OR n.workspace_id IN(SELECT id FROM _shared_workspace_ids))
 AND m.state IN('active','proposed') AND m.topic_id=ANY($2::uuid[]) ORDER BY n.axis,n.name,n.id`,
    [ws, pending.rows.map((r) => r.topicId)],
  );
  return {
    available: true,
    items: pending.rows
      .filter((r) => resolved.has(r.topicId))
      .map((r) => ({
        ...r,
        name: resolved.get(r.topicId)!.name,
        state: resolved.get(r.topicId)!.state,
        axes: axes.rows
          .filter((a) => a.topic === r.topicId)
          .map(({ id, name, axis, state }) => ({ id, name, axis, state })),
      })),
  };
}

export async function decideQuestions(
  db: Db,
  ws: string,
  scope: string,
  topic: string,
  questionIds: string[],
  state: 'confirmed' | 'rejected',
  actor: string,
) {
  if (!(await topicAssignmentsReady(db))) return;
  await lockTopics(db, ws);
  const ids = [...new Set(questionIds)];
  const rows = await db.query(
    `SELECT a.state FROM content_question_topics a
 JOIN mn_scopes s ON s.workspace_id=a.workspace_id AND s.id=a.scope_id
 JOIN v_question_ledger q ON q.workspace_id=a.workspace_id AND q.id=a.question_id AND s.id=ANY(q.scope_ids)
 JOIN kernel_registry_entries n ON n.id=a.topic_id AND (n.workspace_id=$1 OR n.workspace_id IN(SELECT id FROM _shared_workspace_ids))
 WHERE a.workspace_id=$1 AND a.scope_id=$2 AND a.topic_id=$3 AND a.question_id=ANY($4::uuid[]) AND n.state IN('candidate','confirmed','merged') FOR UPDATE OF a`,
    [ws, scope, topic, ids],
  );
  if (rows.rows.length !== ids.length || rows.rows.some((r) => r.state !== 'proposed' && r.state !== state))
    return;
  const [effective] = await resolveTopicEntries(db, ws, [topic]);
  if (!effective) return;
  if (state === 'confirmed') {
    if (effective.state === 'candidate' && !(await decideEntry(db, ws, effective.id, 'confirmed'))) return;
    await confirmProposedMounts(db, ws, topic);
  }
  const changed = await db.query(
    `UPDATE content_question_topics SET state=$5,decided_by=$6,decided_at=now()
 WHERE workspace_id=$1 AND scope_id=$2 AND topic_id=$3 AND question_id=ANY($4::uuid[]) AND state='proposed' RETURNING question_id`,
    [ws, scope, topic, ids, state, actor],
  );
  return { topicId: topic, scopeId: scope, state, changed: changed.rows.length };
}
