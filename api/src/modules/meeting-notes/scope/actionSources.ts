import { buildStage0, type Stage0Turn } from '../runs/staged/stage0.js';
import type { BusinessMeeting, BusinessScope } from './businessScope.js';
import { spokenDirectory } from './spokenParties.js';
import type { SuggestDb } from './suggestRepository.js';

type Anchor = {
  workspace: string;
  meeting: string;
  key: string;
  turns: number[];
  at?: string;
  created?: string;
  rawName?: string | null;
  eligible?: boolean;
  agendaAt?: string;
  agenda?: string;
  title?: string;
  quote?: string;
  agendaTurns?: number[];
};
type Doc = BusinessMeeting & { workspace: string };
type Scope = BusinessScope & { createdAt?: string };
type Judge = (xs: unknown[], mode: 'action-scope' | 'scope-witness') => Promise<string[]>;
type Link = {
  meeting: string;
  scope: string;
  kind: Scope['kind'];
  key: string;
  turn: number;
  action: string;
  quote: string;
  existing: boolean;
  agenda?: string;
  direct: boolean;
  focused: boolean;
  classified: boolean;
  verified: boolean;
};
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const compact = (s: string) => norm(s).replace(/\s+/g, '');
const unique = <T>(items: T[]) => [...new Set(items)];

export async function readActionAnchors(db: SuggestDb, ws: string, ids: string[]): Promise<Anchor[]> {
  if (!ws || !ids.length) return [];
  const result = await db.query(
    `WITH nodes AS (
 SELECT d.meeting_id::text AS meeting,d.id,'decision' AS kind,d.anchor_turns,d.proposer_raw_name AS owner,true AS eligible,d.created_at,greatest(d.created_at,d.updated_at) AS written FROM mn_decisions d
 WHERE d.workspace_id=$1 AND d.meeting_id::text=ANY($2::text[]) AND d.source='staged'
 AND d.node_status='active' AND d.retracted_at IS NULL AND d.confidentiality IN ('internal','public')
 AND d.is_current AND d.superseded_by_id IS NULL
 UNION ALL
 SELECT c.meeting_id::text,c.id,'commitment',c.anchor_turns,c.raw_name,coalesce(c.state IN ('on_track','at_risk','slipped','done'),false),c.created_at,greatest(c.created_at,c.updated_at) FROM mn_commitments c
 WHERE c.workspace_id=$1 AND c.meeting_id::text=ANY($2::text[]) AND c.source='staged'
 AND c.node_status='active' AND c.retracted_at IS NULL AND c.confidentiality IN ('internal','public'))
 SELECT $1::text AS workspace,n.meeting,'mn.'||n.kind||':'||n.id::text AS key,n.anchor_turns AS turns,
 n.owner AS "rawName",n.eligible,to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created,
 to_char(n.written AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
 to_char(g.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "agendaAt",
 g.id::text AS agenda,g.title,g.quote,g.anchor_turns AS "agendaTurns"
 FROM nodes n JOIN assets a ON a.workspace_id=$1 AND a.id=n.meeting
 LEFT JOIN mn_agenda_members m ON m.node_type=n.kind AND m.node_id=n.id
 LEFT JOIN mn_agenda_items g ON g.id=m.agenda_item_id AND g.workspace_id=$1 AND g.meeting_id::text=n.meeting AND g.source='staged'
 WHERE a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE AND a.metadata->>'archived' IS DISTINCT FROM 'true'
 AND a.confidentiality IN ('internal','public') ORDER BY n.meeting,key,agenda`,
    [ws, ids],
  );
  return result.rows;
}

// An empty span list is explicit evidence that this paragraph contains
// no recorded speech. Ordinary transcripts have no span metadata.
export function speechParts(t: Stage0Turn) {
  return t.speechSpans?.map(({ from, to }) => t.text.slice(from, to)) ?? [t.text];
}

export function sourceLocator(content: string) {
  // Keep original turn numbering, including the parts beyond the list preview.
  const turns = buildStage0({ content }).turns.map((t) =>
    speechParts(t).map((part) => norm(part.replace(/<!--[\s\S]*?-->/g, ''))),
  );
  const locate = (quote: string, points: number[]) => {
    const needle = compact(quote);
    if (needle.length < 6 || !Array.isArray(points)) return;
    const hits = unique(points).flatMap((i) =>
      Number.isInteger(i) && i > 0 && turns[i - 1]
        ? turns[i - 1].filter((part) => compact(part).includes(needle)).map((part) => ({ turn: i, part }))
        : [],
    );
    if (hits.length !== 1) return;
    const [{ turn, part }] = hits;
    const text = part.replace(/\s+/g, ' ');
    const positions = Array.from(text.matchAll(/\S/g), (m) => m.index!);
    const off = compact(text).indexOf(needle);
    if (compact(text).lastIndexOf(needle) !== off) return;
    const start = positions[off],
      end = positions[off + needle.length - 1] + 1;
    // The tokenizer accepts Unicode scalar values. Trim an incomplete
    // surrogate at a cut edge while leaving every complete pair intact.
    const context = text
      .slice(Math.max(0, start - 70), end + 70)
      .replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, '');
    return { turn, context };
  };
  return locate;
}

// The immutable quote must still occur in exactly one of the original numbered
// turns. Never repair a stale anchor by searching for similar text elsewhere.
export async function traceActions(
  ws: string,
  docs: Doc[],
  scopes: Scope[],
  deny: ReadonlySet<string>,
  protectedNames: string[],
  anchors: Anchor[],
  judge: Judge,
) {
  if (!ws) throw Error('source workspace required');
  const directory = (['project', 'client'] as const)
    .flatMap((kind) => spokenDirectory(scopes, protectedNames, kind).parties)
    .filter((p) => p.s.status === 'active');
  const byKey = new Map<string, Anchor[]>();
  for (const a of anchors) {
    if (a.workspace !== ws) continue;
    const key = a.meeting + ':' + a.key;
    byKey.set(key, [...(byKey.get(key) ?? []), a]);
  }
  const stats = { nodes: 0, quoted: 0, aligned: 0, agenda: 0, competing: 0, unresolved: 0 };
  const links: Link[] = [],
    primary: unknown[] = [],
    secondary: unknown[] = [];
  for (const d of docs) {
    if (d.workspace !== ws || !d.when || !d.text.trim()) continue;
    const locate = sourceLocator(d.text);
    for (const node of d.nodes) {
      if (
        !node.key ||
        !node.sourceText ||
        !node.originalAction ||
        !['mn.commitment', 'mn.decision'].includes(node.kind)
      )
        continue;
      stats.nodes++;
      if (!node.quote || compact(node.quote).length < 6) continue;
      stats.quoted++;
      const marks = byKey.get(d.id + ':' + node.key) ?? [];
      const quote = norm(node.quote),
        action = norm(node.sourceText);
      const proof = locate(
        quote,
        marks.flatMap((a) => a.turns ?? []),
      );
      if (!proof || quote.length > 300 || action.length > 320) continue;
      stats.aligned++;
      const agendas = marks.filter(
        (m) => m.agenda && m.title && m.quote && locate(m.quote, m.agendaTurns ?? []),
      );
      if (agendas.length) stats.agenda++;
      let assigned = false;
      for (const kind of ['project', 'client'] as const) {
        const choices = directory
          .filter((p) => p.s.kind === kind)
          .flatMap(({ s, locate: name }) => {
            const direct = !!name(quote),
              focused = !!name(action);
            const agenda = agendas.find((t) => name(norm(t.title!)) && name(norm(t.quote!)));
            if (!direct && !agenda && !(focused && name(proof.context))) return [];
            return [{ s, direct, focused, agenda }];
          });
        if (choices.length > 1) {
          stats.competing++;
          continue;
        }
        const c = choices[0];
        if (!c || deny.has(d.id + ':' + c.s.id)) continue;
        const { s, direct, focused, agenda } = c;
        // An explicit alternative in the action cannot be silently overridden
        // by a candidate that happens to occur in the surrounding discussion.
        if (directory.some((p) => p.s.kind === kind && p.s.id !== s.id && p.locate(action))) {
          stats.competing++;
          continue;
        }
        const created = (s as Scope).createdAt;
        const candidate = { 类型: kind === 'project' ? '项目' : '相关方', 对象: s.name };
        const original = { 原话: quote, 同轮: proof.context, ...(agenda ? { 议程引文: agenda.quote } : {}) };
        primary.push({ ...candidate, 行动: action, ...original });
        secondary.push({ ...original, ...candidate });
        links.push({
          meeting: d.id,
          key: node.key,
          scope: s.id,
          kind,
          turn: proof.turn,
          quote: compact(quote),
          action: compact(action),
          agenda: agenda?.agenda,
          existing: !!created && created < d.when,
          direct,
          focused,
          classified: false,
          verified: false,
        });
        assigned = true;
      }
      if (!assigned) stats.unresolved++;
    }
  }
  const answers = primary.length ? await judge(primary, 'action-scope') : [];
  if (answers.length !== primary.length) throw Error('action scope count');
  const reviewed = links.flatMap((l, i) => {
    l.classified = answers[i] === (l.kind === 'project' ? 'A' : 'B');
    return l.classified ? [i] : [];
  });
  const checks = reviewed.length
    ? await judge(
        reviewed.map((i) => secondary[i]),
        'scope-witness',
      )
    : [];
  if (checks.length !== reviewed.length) throw Error('witness count');
  reviewed.forEach((i, j) => {
    links[i].verified = checks[j] === 'Y';
  });
  return { links, stats };
}
export function chooseSources(links: Link[], first: boolean) {
  const groups = new Map<string, Link[]>();
  for (const l of links) {
    if (!l.verified) continue;
    const key = l.meeting + ':' + l.kind;
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }
  return [...groups.values()].flatMap((group) => {
    const { meeting, kind } = group[0];
    const selected = unique(group.map((l) => l.scope));
    if (kind === 'project' && selected.length !== 1) return [];
    return selected.flatMap((scope) => {
      const evidence = group.filter((l) => l.scope === scope && (!first || l.existing));
      const strong = evidence.some(
        (a) =>
          a.direct &&
          a.focused &&
          evidence.some(
            (b) =>
              b.key !== a.key &&
              b.turn !== a.turn &&
              !b.quote.includes(a.quote) &&
              !a.quote.includes(b.quote) &&
              a.action !== b.action &&
              (b.direct || b.agenda),
          ),
      );
      return strong ? [{ meeting, scope, kind }] : [];
    });
  });
}
