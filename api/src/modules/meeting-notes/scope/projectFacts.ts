import type { ProjectEdge } from './projectContinuation.js';
import type { SuggestDb } from './suggestRepository.js';
import type { semanticProject } from './projectSemantics.js';

export type BusinessNode = {
  key: string;
  kind: string;
  text: string;
  actor?: string;
  quote?: string;
  originalAction?: boolean;
  /** Eligible for checking against the transcript. Never use the rationale as the action itself. */
  sourceText?: string;
  organization?: string;
  decision?: string;
};
type Facts = {
  targets: Set<string>;
  nodes: BusinessNode[];
  texts: string[];
  links: Set<string>;
  staged: boolean;
  edges: ProjectEdge[];
};
type Choice = NonNullable<ReturnType<typeof semanticProject>>;

// The caller supplies only visible meeting IDs. No project labels, generated summaries or reference IDs enter the text.
export async function readProjectFacts(db: SuggestDb, workspaceId: string, ids: string[]) {
  const result = new Map<string, Facts>();
  if (!ids.length) return result;
  const definitions = [
    ['mn_decisions', 'meeting_id', 'mn.decision', "concat_ws('。',title,rationale)", 'proposer_person_id'],
    ['mn_commitments', 'meeting_id', 'mn.commitment', 'text', 'person_id'],
    ['mn_open_questions', 'first_raised_meeting_id', 'mn.question', 'text', 'owner_person_id'],
    ['mn_judgments', 'abstracted_from_meeting_id', 'mn.judgment', 'text', 'author_person_id'],
  ];
  const quotes: Record<string, string> = {
    'mn.decision':
      "CASE WHEN metadata->>'origin' IS DISTINCT FROM 'summary' AND NOT (coalesce(metadata,'{}'::jsonb) ? 'summaryConflict') THEN coalesce(metadata->>'quote','') END",
    'mn.commitment':
      "CASE WHEN evidence_refs->0->>'source' IS NULL AND NOT coalesce(evidence_refs,'[]'::jsonb) @> '[{\"source\":\"summary_conflict\"}]'::jsonb THEN coalesce(evidence_refs->0->>'quote','') END",
  };
  const statements: Record<string, string> = {
    'mn.decision': `CASE WHEN is_current AND superseded_by_id IS NULL AND (${quotes['mn.decision']}) IS NOT NULL THEN title END`,
    'mn.commitment': `CASE WHEN (${quotes['mn.commitment']}) IS NOT NULL THEN text END`,
    'mn.question':
      "CASE WHEN metadata->>'origin' IS DISTINCT FROM 'summary' AND NOT (coalesce(metadata,'{}'::jsonb) ? 'summaryConflict') THEN text END",
  };
  const sql = definitions
    .map(
      ([
        table,
        meeting,
        kind,
        body,
        actor,
      ]) => `SELECT ${meeting}::text AS id,'${kind}' AS kind,id::text AS node,${body} AS body,source,${actor}::text AS actor,${quotes[kind] ?? 'NULL::text'} AS quote,${statements[kind] ?? 'NULL::text'} AS statement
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
    if (!result.has(row.id))
      result.set(row.id, {
        targets: new Set(),
        nodes: [],
        texts: [],
        links: new Set(),
        staged: false,
        edges: [],
      });
    result.get(row.id)!.nodes.push({
      key: row.kind + ':' + row.node,
      kind: row.kind,
      text,
      ...(typeof row.statement === 'string' && row.statement.trim()
        ? { sourceText: row.statement.trim() }
        : {}),
      actor: row.actor ?? undefined,
      ...(row.source === 'staged' && typeof row.quote === 'string' ? { originalAction: true } : {}),
      ...(row.source === 'staged' && typeof row.quote === 'string' && row.quote.trim()
        ? { quote: row.quote.trim() }
        : {}),
    });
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
    `SELECT meeting_id::text AS id,id::text AS edge_id,evidence->0->>'quote' AS quote,layer,rel,src_type,src_id::text,dst_type,dst_id::text FROM mn_relations
 WHERE workspace_id=$1 AND meeting_id::text=ANY($2::text[]) AND status='active'
 AND ((layer='L2' AND rel IN ('progresses','based_on','reaffirms','resolves','same_as','completes'))
 OR (layer='L1' AND rel='implements' AND src_type='mn.commitment' AND dst_type='mn.decision'))`,
    [workspaceId, ids],
  );
  for (const edge of edges.rows) {
    const from = owners.get(edge.src_type + ':' + edge.src_id);
    const to = owners.get(edge.dst_type + ':' + edge.dst_id);
    if (edge.layer === 'L1') {
      if (from && from === edge.id && to === from) {
        const action = result.get(from)?.nodes.find((n) => n.key === edge.src_type + ':' + edge.src_id);
        const decision = edge.dst_type + ':' + edge.dst_id;
        if (action)
          action.decision = action.decision === undefined || action.decision === decision ? decision : '';
      }
      continue;
    }
    if (from && from === edge.id && to && to !== from) {
      if (edge.layer === 'L2' && edge.edge_id && typeof edge.quote === 'string' && edge.quote.trim()) {
        result.get(from)?.edges.push({
          workspaceId,
          id: edge.edge_id,
          meeting: from,
          prior: to,
          rel: edge.rel,
          source: edge.src_type + ':' + edge.src_id,
          target: edge.dst_type + ':' + edge.dst_id,
          quote: edge.quote,
        });
      }
      // These relations need endpoint checks. Never promote them into general meeting links.
      if (edge.rel === 'same_as' || edge.rel === 'completes') continue;
      result.get(from)?.links.add(to);
      result.get(from)?.targets.add(edge.dst_type + ':' + edge.dst_id);
    }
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
