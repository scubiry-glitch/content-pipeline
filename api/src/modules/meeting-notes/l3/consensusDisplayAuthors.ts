import type { DatabaseAdapter } from '../types.js';

type Card = Record<string, any>;

// The stored analysis uses local IDs and the axis uses UUIDs. Match the words of
// the whole card, including the reason for each position, before borrowing a label.
function signature(card: Card | null): string | undefined {
  if (card?.kind !== 'divergence' || typeof card.text !== 'string' || !card.text.trim() ||
      !Array.isArray(card.sides) || card.sides.length < 2) return;
  const positions = [];
  for (const side of card.sides) {
    if (typeof side?.stance !== 'string' || !side.stance.trim() ||
        (side.reason != null && typeof side.reason !== 'string')) return;
    positions.push([side.stance, side.reason ?? '']);
  }
  return JSON.stringify([card.text, positions]);
}

function uniqueCards(cards: Card[]) {
  const bySignature = new Map<string, Card | null>();
  for (const card of cards) {
    const key = signature(card);
    if (key) bySignature.set(key, bySignature.has(key) ? null : card);
  }
  return bySignature;
}

function hasSupporters(card: Card) {
  const value = card.supportedBy ?? card.supported_by;
  return value != null && (!Array.isArray(value) || value.length > 0);
}

export function projectConsensusAuthors(rows: Card[], stored: unknown): Card[] {
  const originals = uniqueCards(rows);
  const details = uniqueCards(Array.isArray(stored) ? stored : []);
  return rows.map(row => {
    const { can_project_authors, ...card } = row;
    const key = signature(card);
    if (!can_project_authors || !key || originals.get(key) !== row) return card;
    const detail = details.get(key);
    if (!detail || detail.manualOverride || hasSupporters(card)) return card;
    const supporters = detail.supportedBy ?? detail.supported_by ?? [];
    if (!Array.isArray(supporters) || !supporters.every(ref => typeof ref === 'string' && ref.trim())) return card;
    const empty = card.sides.every((s: Card) => Array.isArray(s.by) && !s.by.length);
    const authors = detail.sides.map((s: Card) => s.by ?? s.by_ids);
    const documented = authors.every((refs: unknown) => Array.isArray(refs) && refs.length > 0 &&
      refs.every(ref => typeof ref === 'string' && ref.trim()));
    if (!empty || !documented || detail.sides.some((s: Card) => s.manualOverride)) return card;
    return {
      ...card,
      ...(supporters.length ? { display_supported_by: supporters } : {}),
      sides: card.sides.map((s: Card, index: number) => ({ ...s, display_by: authors[index] })),
    };
  });
}

/** Read both representations together so a concurrent edit cannot supply an older set of authors. */
export async function readAxisConsensus(db: DatabaseAdapter, meetingId: string, workspaceId: string | null, includeStored: boolean) {
  const { rows } = await db.query(
    `SELECT CASE WHEN $3::boolean AND a.metadata#>>'{analysis,manualOverride}' IS DISTINCT FROM 'true'
                 THEN a.metadata#>'{analysis,consensus}' END AS stored,
            (SELECT jsonb_agg(to_jsonb(card) - 'seq' ORDER BY card.seq)
               FROM (
                 SELECT ci.id, ci.kind, ci.item_text AS text, ci.supported_by, ci.seq,
                        ci.source IN ('staged', 'claude_cli') AND
                          bool_and(s.source IS NOT NULL AND s.source = ci.source) AS can_project_authors,
                        COALESCE(jsonb_agg(jsonb_build_object('stance', s.stance, 'reason', s.reason, 'by', s.by_ids)
                                 ORDER BY s.seq) FILTER (WHERE s.id IS NOT NULL), '[]'::jsonb) AS sides
                   FROM mn_consensus_items ci
                   LEFT JOIN mn_consensus_sides s ON s.item_id = ci.id AND s.workspace_id = ci.workspace_id
                  WHERE ci.meeting_id = a.id AND ci.workspace_id = a.workspace_id
                  GROUP BY ci.id
               ) card) AS cards
       FROM assets a
      WHERE a.id = $1::text AND ($2::uuid IS NULL OR a.workspace_id = $2::uuid
                                OR a.workspace_id IN (SELECT id FROM workspaces WHERE is_shared))`,
    [meetingId, workspaceId, includeStored],
  );
  return projectConsensusAuthors(rows[0]?.cards ?? [], rows[0]?.stored);
}
