import type { StorylineQueryClient } from '../storylines/repository.js';
import type { KnowledgeProjection } from './projection.js';

const idOf = (f: { kind: string; id: string }) => f.kind + ':' + f.id;

export async function visibleStorylineEvidence(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  p: KnowledgeProjection,
  nodes: KnowledgeProjection['nodes'],
) {
  const { readStorylineLedger, readBusinessRelations, visibleFamilies } = await import(
    '../../meeting-notes/index.js'
  );
  // Reuse the ledger's visibility rules. Hidden, withdrawn and excluded endpoints
  // cannot create a relationship, even when the old line remains in the index.
  const ledger = p.growth && nodes.length ? await readStorylineLedger(db, ws, scope) : [];
  const ledgerById = new Map(ledger.map((f) => [idOf(f), f]));
  const points = nodes.flatMap((n) => {
    if (!p.growth || !n.meetingId || !n.lineKeys.length) return [];
    const kind = n.kind === 'meeting_question' ? 'question' : n.signalType;
    if (!kind) return [];
    const key = kind + ':' + n.id,
      hint = p.issueHints.get(key),
      f = ledgerById.get(key);
    if (!hint || hint.blocked || f?.blockedLink) return [];
    if (['question', 'decision', 'commitment'].includes(kind) && (!f || f.meetingId !== n.meetingId)) return [];
    return [
      {
        id: n.id,
        kind,
        text: n.title,
        meetingId: n.meetingId,
        state: f?.state,
        project: hint.project,
        projectName: hint.projectName,
        agenda: hint.agenda,
        anchors: f?.anchors,
      },
    ];
  });
  const edges = points.length ? await readBusinessRelations(db, ws, scope, points) : [];
  const families = await visibleFamilies(db, ws, [...new Set([...points, ...edges].map((x) => x.meetingId))]);
  return { points, edges, families };
}
