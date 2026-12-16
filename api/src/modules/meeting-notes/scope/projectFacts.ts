import type { SuggestDb } from './suggestRepository.js';
import type { semanticProject } from './projectSemantics.js';

type Facts = { texts: string[]; links: Set<string>; staged: boolean };
type Choice = NonNullable<ReturnType<typeof semanticProject>>;

// The caller supplies only visible meeting IDs. No project labels, generated summaries or reference IDs enter the text.
export async function readProjectFacts(db: SuggestDb, workspaceId: string, ids: string[]) {
  const result = new Map<string, Facts>();
  if (!ids.length) return result;
  const definitions = [
    ['mn_decisions', 'meeting_id', 'mn.decision', "concat_ws('。',title,rationale)"],
    ['mn_commitments', 'meeting_id', 'mn.commitment', 'text'],
    ['mn_open_questions', 'first_raised_meeting_id', 'mn.question', 'text'],
    ['mn_judgments', 'abstracted_from_meeting_id', 'mn.judgment', 'text'],
  ];
  const sql = definitions
    .map(
      ([
        table,
        meeting,
        kind,
        body,
      ]) => `SELECT ${meeting}::text AS id,'${kind}' AS kind,id::text AS node,${body} AS body,source
 FROM ${table} WHERE workspace_id=$1 AND ${meeting}::text=ANY($2::text[])
 AND retracted_at IS NULL AND node_status='active' AND confidentiality IN ('public','internal')`,
    )
    .join(' UNION ALL ');
  const nodes = await db.query(sql + ' ORDER BY 1,2,3', [workspaceId, ids]);
  const owners = new Map(ids.map((id) => ['mn.meeting:' + id, id]));
  const groups = new Map<string, Map<string, string[]>>();
  for (const row of nodes.rows) {
    const text = row.body?.normalize('NFKC').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    owners.set(row.kind + ':' + row.node, row.id);
    if (!result.has(row.id)) result.set(row.id, { texts: [], links: new Set(), staged: false });
    if (row.source === 'staged') result.get(row.id)!.staged = true;
    if (!groups.has(row.id)) groups.set(row.id, new Map());
    const kinds = groups.get(row.id)!;
    if (!kinds.has(row.kind)) kinds.set(row.kind, []);
    kinds.get(row.kind)!.push(text);
  }
  // Interleave the four types so that a long action list cannot crowd out the decision and problem.
  for (const [id, kinds] of groups) {
    const rows = [...kinds.values()];
    const seen = new Set<string>();
    for (let i = 0; i < Math.max(...rows.map((r) => r.length)); i++)
      for (const row of rows) {
        const text = row[i];
        if (!text || seen.has(text)) continue;
        seen.add(text);
        result.get(id)!.texts.push(text);
      }
  }
  const edges = await db.query(
    `SELECT meeting_id::text AS id,src_type,src_id::text,dst_type,dst_id::text FROM mn_relations
 WHERE workspace_id=$1 AND meeting_id::text=ANY($2::text[]) AND layer='L2' AND status='active'
 AND rel IN ('progresses','based_on','reaffirms','resolves')`,
    [workspaceId, ids],
  );
  for (const edge of edges.rows) {
    const from = owners.get(edge.src_type + ':' + edge.src_id);
    const to = owners.get(edge.dst_type + ':' + edge.dst_id);
    if (from && from === edge.id && to && to !== from) result.get(from)?.links.add(to);
  }
  return result;
}

// One vote per distinct earlier meeting. A competing project always blocks this promotion.
export function factDecision(guess: Choice, linkedProjects: string[]): Choice {
  if (linkedProjects.some((id) => id !== guess.scopeId)) return { ...guess, action: 'review' };
  if (
    linkedProjects.length >= 2 &&
    guess.score >= 0.24 &&
    guess.margin >= 0.05 &&
    guess.parts >= 2 &&
    guess.votes * 2 >= guess.parts
  )
    return { ...guess, action: 'bind' };
  return guess;
}
