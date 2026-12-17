import type { StorylineQueryClient } from '../storylines/repository.js';
import { loadKnowledgeProjection } from './projection.js';
import { readBoard } from './storylineBoard.js';

export async function readLedgerReferences(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  keys: string[],
) {
  const projection = await loadKnowledgeProjection(db, ws, scope);
  const { data } = await readBoard(db, ws, projection, {
    scopeId: scope ?? undefined,
    limit: projection.lines.length,
    offset: 0,
  });
  const requested = new Set(keys);
  return data.items.flatMap(({ lineId, label, version, issues }) => {
    const ids = new Set(
      issues.flatMap((i) => i.facts.flatMap((f) => f.sources.map((source) => source.kind + ':' + source.id))),
    );
    return [...ids].filter((id) => requested.has(id)).map((ledger) => ({ ledger, lineId, label, version }));
  });
}
