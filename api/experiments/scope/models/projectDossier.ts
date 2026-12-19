import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import type { RoleResult } from '../../../scripts/knowledge/scope/commissionRoles.js';
import type { indexDefinitions } from '../../../scripts/knowledge/scope/projectDefinitions.js';
import { projectSources } from '../../../scripts/knowledge/scope/projectTimeline.js';
import { stageStatements } from '../../../scripts/knowledge/scope/attribution.js';

type Index = Awaited<ReturnType<typeof indexDefinitions>>;
type Point = NonNullable<ReturnType<Index['data']['get']>>['actions'][number];
type Doc = BusinessMeeting & { workspace: string };
type Scope = BusinessScope & { createdAt?: string };
type Fact = Point & { clients: string[]; roles: RoleResult['links']; decision?: string; criterion: boolean };
type Episode = {
  meeting: string;
  family: string;
  when: string;
  goals: Point[];
  decisions: Fact[];
  deliveries: Fact[];
  criteria: string[];
};
type Archive = { scope: string; description?: string; sources: Episode[] };
type Match = {
  scope: string;
  meeting: string;
  current: string;
  source: string;
  statement: number;
  priorStatement: number;
  counter: string;
  score: number;
  contrast: number;
  owner: boolean;
  linked: boolean;
  client: boolean;
  criterion: boolean;
  kind: 'goal' | 'decision' | 'delivery';
};
export type DossierResult = {
  meeting: string;
  named: string[];
  dossiers: Map<string, Archive>;
  evidence: Match[];
  goal?: string;
  execution?: string;
  agreed?: string;
  coherent?: string;
  repeated?: string;
  distinct?: string;
  declared?: string;
  witnessed?: string;
  accepted?: string;
};
const unique = <T>(values: T[]) => [...new Set(values)];
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
type Case = { 决定: string; 原话: string };
export async function reviewCriteria(
  ws: string,
  docs: Doc[],
  index: Index,
  judge: (xs: Pick<Case, '原话'>[], mode: 'criterion' | 'criterion-quote') => Promise<string[]>,
) {
  if (!ws || index.cards.workspace !== ws) throw Error('dossier workspace mismatch');
  const cases: { key: string; input: Case }[] = [];
  for (const d of docs) {
    if (d.workspace !== ws || !d.when || !d.text.trim()) continue;
    const body = stageStatements(d).map(norm).join('。');
    const actions = index.data.get(d.id)?.actions ?? [];
    const eligible = actions.flatMap((a) => {
      const node = d.nodes.find((n) => n.key === a.key);
      if (
        node?.kind !== 'mn.decision' ||
        !node.originalAction ||
        !node.sourceText ||
        !node.quote ||
        norm(node.quote).length < 6 ||
        !body.includes(norm(node.quote))
      )
        return [];
      if (!a.terms.some((t) => norm(node.quote!).includes(t))) return [];
      return [{ key: a.key, input: { 决定: node.sourceText, 原话: node.quote } }];
    });
    // Bound the offline cost. Prefer decisions implemented by a commitment.
    const linked = new Set(
      d.nodes.filter((n) => n.kind === 'mn.commitment' && n.sourceText).map((n) => n.decision),
    );
    cases.push(...eligible.sort((a, b) => Number(linked.has(b.key)) - Number(linked.has(a.key))).slice(0, 2));
  }
  const verdicts = cases.length
    ? await judge(
        cases.map((r) => r.input),
        'criterion',
      )
    : [];
  if (verdicts.length !== cases.length) throw Error('criterion count mismatch');
  const selected = cases.filter((_, i) => verdicts[i] === 'Y');
  if (!selected.length) return new Set<string>();
  const quotes = await judge(
    selected.map(({ input }) => ({ 原话: input.原话 })),
    'criterion-quote',
  );
  if (quotes.length !== selected.length) throw Error('criterion quote count mismatch');
  return new Set(selected.filter((_, i) => quotes[i] === 'C').map((c) => c.key));
}

function episodes(
  ws: string,
  index: Index,
  docs: Doc[],
  catalog: Scope[],
  deny: ReadonlySet<string>,
  roles: RoleResult['links'],
  criteria: ReadonlySet<string>,
) {
  const clients = new Set(
    catalog.filter((s) => s.status === 'active' && s.kind === 'client').map((s) => s.id),
  );
  const records = new Map<string, Episode>();
  for (const d of docs) {
    const record = index.data.get(d.id);
    if (d.workspace !== ws || !record || !d.when || !d.text.trim()) continue;
    const row = index.cards.rows.find((r) => r.id === d.id);
    if (!row) continue;
    const nodes = new Map(d.nodes.map((n) => [n.key, n]));
    const actions = record.actions.flatMap((p) => {
      const n = nodes.get(p.key);
      if (!n?.sourceText) return [];
      const parties = roles.filter(
        (r) =>
          r.key === p.key &&
          r.meeting === d.id &&
          ['收', '验', '委'].includes(r.role) &&
          clients.has(r.scope) &&
          !deny.has(d.id + ':' + r.scope),
      );
      return [
        {
          ...p,
          roles: parties,
          clients: unique(parties.map((r) => r.scope)),
          criterion: n.kind === 'mn.decision' && criteria.has(p.key),
        },
      ];
    });
    const decisions = actions.filter((p) => nodes.get(p.key)?.kind === 'mn.decision');
    const deliveries = actions
      .filter((p) => nodes.get(p.key)?.kind === 'mn.commitment')
      .map((a) => {
        const parent = decisions.find((p) => p.key === nodes.get(a.key)?.decision);
        return { ...a, decision: parent?.key };
      });
    records.set(d.id, {
      meeting: d.id,
      when: row.when,
      family: row.family,
      goals: record.goal,
      decisions,
      deliveries,
      criteria: decisions.filter((a) => a.criterion).map((a) => a.key),
    });
  }
  return records;
}

export function compileDossiers(
  ws: string,
  index: Index,
  docs: Doc[],
  catalog: Scope[],
  deny: ReadonlySet<string>,
  roles: RoleResult['links'],
  criteria: ReadonlySet<string>,
  attributed?: (meeting: string, scope: string, key: string) => boolean,
) {
  const { cards, similarity } = index;
  if (!ws || ws !== cards.workspace) throw Error('dossier workspace mismatch');
  const records = episodes(ws, index, docs, catalog, deny, roles, criteria);
  const projects = new Map(
    catalog
      .filter(
        (s) => s.status === 'active' && s.kind === 'project' && cards.projects.some((p) => p.id === s.id),
      )
      .map((s) => [s.id, s]),
  );
  return (meeting: string, first: boolean): DossierResult => {
    const q = cards.rows.find((r) => r.id === meeting);
    const current = records.get(meeting);
    const dossiers = new Map<string, Archive>();
    const evidence: Match[] = [];
    const out: DossierResult = { meeting, named: q?.named ?? [], dossiers, evidence };
    if (!q || !current) return out;
    const sources = projectSources(cards.rows, q, first, deny);
    const seen = new Set<string>();
    for (const [source, id] of sources) {
      const s = projects.get(id);
      let rec = records.get(source);
      if (!rec || !s || seen.has(rec.family) || (first && (!s.createdAt || s.createdAt >= q.when))) continue;
      if (attributed) {
        const decisions = rec.decisions.filter((n) => attributed(source, id, n.key));
        const deliveries = rec.deliveries
          .filter((n) => attributed(source, id, n.key))
          .map((n) => ({
            ...n,
            decision: decisions.some((p) => p.key === n.decision) ? n.decision : undefined,
          }));
        rec = {
          ...rec,
          decisions,
          deliveries,
          criteria: decisions.filter((n) => n.criterion).map((n) => n.key),
        };
      }
      if (!rec.goals.length || (!rec.decisions.length && !rec.deliveries.length)) continue;
      const archive = dossiers.get(id) ?? {
        scope: id,
        description: s.description?.trim() || undefined,
        sources: [],
      };
      archive.sources.push(rec);
      dossiers.set(id, archive);
      seen.add(rec.family);
    }
    if (dossiers.size < 2) return out;
    // For each query fact, compare the best record per independent meeting.
    // A second meeting of the same project must beat the strongest rival.
    function compare(kind: Match['kind'], select: (r: Episode) => Point[]) {
      for (const x of select(current!)) {
        const candidates = [...dossiers.values()]
          .flatMap((p) =>
            p.sources.flatMap((r) => {
              const best = select(r)
                .map((y) => ({ y, score: similarity(x, y) }))
                .sort((a, b) => b.score - a.score)[0];
              return best ? [{ scope: p.scope, rec: r, ...best }] : [];
            }),
          )
          .sort((a, b) => b.score - a.score);
        const top = candidates[0];
        const rival = candidates.find((c) => c.scope !== top.scope);
        if (!top || !rival || top.score <= Math.max(0, rival.score) + 1e-8) continue;
        if (q!.blocked.has(top.scope) || deny.has(meeting + ':' + top.scope)) continue;
        for (const t of candidates) {
          if (t.scope !== top.scope || t.score <= Math.max(0, rival.score) + 1e-8) break;
          const y = t.y;
          const a = kind === 'goal' ? undefined : (x as Fact),
            b = kind === 'goal' ? undefined : (y as Fact);
          evidence.push({
            kind,
            scope: t.scope,
            meeting: t.rec.meeting,
            current: x.key,
            source: y.key,
            statement: x.statement,
            priorStatement: y.statement,
            counter: rival.rec.meeting,
            score: t.score,
            contrast: t.score - rival.score,
            owner: !!x.actor && x.actor === y.actor,
            linked:
              !!a?.decision &&
              !!b?.decision &&
              evidence.some(
                (e) => e.meeting === t.rec.meeting && e.current === a.decision && e.source === b.decision,
              ),
            client: !!a?.roles.some((c) => b?.roles.some((k) => c.scope === k.scope && c.role === k.role)),
            criterion: !!a?.criterion && !!b?.criterion && norm(a.text) === norm(b.text),
          });
        }
      }
    }
    compare('goal', (r) => r.goals);
    compare('decision', (r) => r.decisions);
    compare('delivery', (r) => r.deliveries);
    function winner(rows: Match[]) {
      const byProject = new Map<string, number>();
      // One vote per target fact, independently of the size of the project.
      const counted = new Set<string>();
      for (const m of rows) {
        if (counted.has(m.current)) continue;
        counted.add(m.current);
        byProject.set(m.scope, (byProject.get(m.scope) ?? 0) + m.contrast);
      }
      const [best, next] = [...byProject].sort((a, b) => b[1] - a[1]);
      return best && best[1] > (next?.[1] ?? 0) + 1e-8 ? best[0] : undefined;
    }
    out.goal = winner(evidence.filter((m) => m.kind === 'goal'));
    out.execution = winner(evidence.filter((m) => m.kind !== 'goal'));
    const scope = out.goal;
    if (!scope || scope !== out.execution || q.explicit.some((id) => id !== scope)) return out;
    out.agreed = scope;
    const own = evidence.filter((m) => m.scope === scope);
    const goals = own.filter((m) => m.kind === 'goal');
    const actions = own.filter(
      (m) =>
        m.kind !== 'goal' &&
        goals.some(
          (g) =>
            g.statement !== m.statement && g.meeting === m.meeting && g.priorStatement !== m.priorStatement,
        ),
    );
    // The two independent witnesses must support the very same current
    // delivery. Do not combine the goal from one project with another's work.
    if (actions.length) out.coherent = scope;
    const rivalRecords = [...dossiers.values()].filter((p) => p.scope !== scope).flatMap((p) => p.sources);
    function mutual(m: Match, n: Match) {
      const select = (r: Episode) =>
        m.kind === 'goal' ? r.goals : m.kind === 'decision' ? r.decisions : r.deliveries;
      const a = select(records.get(m.meeting)!).find((t) => t.key === m.source)!;
      const b = select(records.get(n.meeting)!).find((t) => t.key === n.source)!;
      const strength = similarity(a, b);
      if (strength <= 0) return false;
      return rivalRecords.every((r) =>
        select(r).every((t) => strength > Math.max(similarity(a, t), similarity(b, t)) + 1e-8),
      );
    }
    const goalsFor = (m: Match) =>
      goals.filter(
        (g) =>
          g.meeting === m.meeting && g.statement !== m.statement && g.priorStatement !== m.priorStatement,
      );
    for (const m of actions) {
      const peers = actions.filter((n) => n.current === m.current && n.meeting !== m.meeting);
      if (!peers.length) continue;
      out.repeated = scope;
      const related = actions.filter(
        (n) =>
          n.meeting === m.meeting && n.statement !== m.statement && n.priorStatement !== m.priorStatement,
      );
      const corroborated = related.some((n) => n.kind !== m.kind);
      if ((m.owner || m.client || m.linked) && (corroborated || q.named.includes(scope)))
        out.witnessed = scope;
      // Two nearest examples can belong to a very broad project. Require
      // the same two sources to recognise one another on both axes.
      if (
        !peers.some(
          (n) =>
            mutual(m, n) &&
            goalsFor(m).some((g) => goalsFor(n).some((h) => h.current === g.current && mutual(g, h))),
        )
      )
        continue;
      out.distinct = scope;
      if (q.named.includes(scope) && q.explicit.includes(scope)) out.declared = scope;
      if (
        (q.named.includes(scope) && (m.owner || m.client || m.linked || q.explicit.includes(scope))) ||
        (corroborated && (m.client || m.linked))
      )
        out.accepted = scope;
    }
    return out;
  };
}
