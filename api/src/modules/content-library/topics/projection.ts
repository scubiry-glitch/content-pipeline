import { ownerIds, uniqueOwners } from '../storylines/subjectRouting.js';
import type { AggregateLine, Catalog, Evidence, Issue } from '../storylines/aggregation.js';
import { sourceKey } from '../storylines/aggregation.js';
import type { StorylineQueryClient as Db } from '../storylines/repository.js';
import { topicAssignmentsReady } from './review.js';

export async function scopedQuestionLines(
  db: Db,
  ws: string,
  scope: string | null,
  catalog: Catalog,
  visible: Map<string, Evidence>,
) {
  const lines = new Map<string, AggregateLine>(),
    assigned = new Map<string, AggregateLine['members']>(),
    confirmed = new Set<string>(),
    pending = new Set<string>();
  const blocked = (node: Evidence, topic: string | null) =>
    node.kind === 'meeting_question' && pending.has(JSON.stringify([node.id, topic]));
  if (
    scope &&
    [...visible.values()].some((n) => n.kind === 'meeting_question') &&
    (await topicAssignmentsReady(db))
  ) {
    const issues = new Map<string, Issue>();
    for (const issue of catalog.issues) for (const id of issue.origins ?? [issue.id]) issues.set(id, issue);
    const subjects = uniqueOwners(catalog.subjects);
    const { rows } = await db.query(
      'SELECT question_id,topic_id,state FROM content_question_topics WHERE workspace_id=$1 AND scope_id=$2 ORDER BY question_id,topic_id',
      [ws, scope],
    );
    for (const r of rows) {
      const issue = issues.get(r.topic_id),
        node = visible.get(sourceKey({ kind: 'meeting_question', id: r.question_id }));
      if (!issue || !node) continue;
      const pair = JSON.stringify([node.id, issue.id]);
      if (r.state !== 'confirmed') {
        pending.add(pair);
        continue;
      }
      const key = 'question-topic:' + issue.id;
      const line =
        lines.get(key) ??
        ({
          key,
          topicId: issue.id,
          label: issue.label,
          subjects: [],
          members: [],
          fixed: true,
        } as AggregateLine);
      if (!confirmed.has(pair)) {
        confirmed.add(pair);
        const member = { node, origins: [key], memberIds: [] as string[] };
        line.members.push(member);
        line.subjects = [
          ...new Set([...line.subjects, ...ownerIds(node, subjects)]),
        ].sort();
        assigned.set(node.id, [...(assigned.get(node.id) ?? []), member]);
      }
      lines.set(key, line);
    }
  }
  return { lines: [...lines.values()], assigned, blocked };
}
