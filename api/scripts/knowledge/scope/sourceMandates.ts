import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { workTerms } from '../../../src/modules/meeting-notes/scope/workProfiles.js';

const norm = (v: string) => v.normalize('NFKC').trim().toLowerCase();
const compact = (v: string) => norm(v).replace(/\s+/g, '');
const veto =
  /仅提及|仅供|参考|参照|对比|举例|比如|例如|备选|未入选|不参与|不归属|不属于|不涉及|无关|排除在外|不再合作/;
const withdrawn = /不参与|不归属|不属于|不涉及|无关|排除在外|不再合作/;
const valid = (s: string) =>
  s.length >= 2 &&
  s.length <= 80 &&
  /\p{L}/u.test(s) &&
  !/^(公司|部门|平台|银行|企业|集团|客户|合作方|项目|团队|组织|其他|总部|我们|对方|业务|机构|相关方)$/.test(
    s,
  );
const includes = (s: string, n: string) =>
  s.includes(n) && (!/^[a-z0-9]+$/.test(n) || s.split(/[^a-z0-9]+/).includes(n));
type Entry = BusinessMeeting & { workspace: string };
type Link = {
  meeting: string;
  scope: string;
  nodes: string[];
  clauses: number[];
  prior?: string;
  priorNode?: string;
};
type Event = { named: boolean; id: string; kind: string; terms: string[]; clause: number };

function directory(catalog: BusinessScope[], protectedNames: string[]) {
  const blocked = new Set(protectedNames.map(norm));
  const labels = catalog
    .flatMap((s) =>
      [...new Set([s.name, ...(s.aliases ?? [])].map(norm).filter(valid))].map((n) => ({ s, n })),
    )
    .sort((a, b) => b.n.length - a.n.length);
  const strip = (v: string) => labels.reduce((t, l) => t.replaceAll(l.n, ' '), v);
  return catalog.map((scope) => {
    const usable = labels.filter(
      (t) => t.s === scope && !blocked.has(t.n) && !labels.some((l) => l.s !== scope && l.n === t.n),
    );
    const longer = labels.filter((t) => t.s !== scope && usable.some((l) => t.n.includes(l.n)));
    const locate = (s: string) => {
      if (!usable.some((l) => includes(s, l.n))) return;
      const masked = longer.reduce((t, l) => t.replaceAll(l.n, ' '.repeat(l.n.length)), s);
      const label = usable.find((l) => includes(masked, l.n));
      if (label)
        return {
          at: masked.indexOf(label.n),
          length: label.n.length,
          canonical: usable.some((l) => l.n === norm(scope.name) && includes(masked, l.n)),
        };
    };
    return { scope, strip, locate };
  });
}

function prepare(m: Entry) {
  const title = norm(m.title);
  const goals = m.goals.map(norm).filter((t) => !veto.test(t));
  const body = norm(m.text.replace(/<!--[\s\S]*?-->/g, ''));
  const clauses = body.split(/[。!?;\n]/).map((t) => t.trim());
  const seen = new Set<string>();
  const events = m.nodes.flatMap((n) => {
    if (!n.sourceText || !n.key || !['mn.decision', 'mn.commitment', 'mn.question'].includes(n.kind))
      return [];
    const text = norm(n.sourceText);
    if (!text || seen.has(compact(text)) || veto.test(text)) return [];
    seen.add(compact(text));
    return [{ id: n.key, kind: n.kind, text }];
  });
  const excluded = [title, ...m.goals.map(norm), ...clauses, ...m.nodes.map((t) => norm(t.text))].filter(
    (t) => withdrawn.test(t),
  );
  return {
    id: m.id,
    when: m.when,
    family: m.family || compact(body),
    body,
    title,
    narrative: norm(m.decisionSummary ?? '')
      .split(/[。!?;\n]/)
      .filter((t) => !veto.test(t)),
    clauses,
    events,
    goals,
    excluded,
  };
}
type Doc = ReturnType<typeof prepare>;
type Label = ReturnType<typeof directory>[number];
const specific = (words: string[]) => words.some((t) => t.length >= 3) || words.length >= 2;
function assess(d: Doc, { scope, strip, locate }: Label, labels: Label[]) {
  const heading = veto.test(d.title) ? undefined : locate(d.title);
  const title = !!heading,
    canonicalTitle = !!heading?.canonical;
  const declared = d.goals.some((g) => locate(g));
  const narrative = d.narrative.filter((t) => locate(t)).map(strip);
  const seen = new Set<string>();
  const competitors = labels.filter((l) => l.scope.kind === scope.kind && l.scope !== scope);
  const spans = d.clauses.flatMap((v, i) => {
    const hit = locate(v);
    if (!hit || veto.test(v) || v === d.title) return [];
    const text = v.slice(Math.max(0, hit.at - 65), hit.at + hit.length + 65);
    if (seen.has(compact(text)) || competitors.some((l) => l.locate(text))) return [];
    seen.add(compact(text));
    return [{ i, text: strip(text) }];
  });
  if (!spans.length || d.excluded.some((t) => locate(t))) return;
  // A claim counts only where the named party and its concrete work are
  // recoverable together. A question is never evidence of a decision.
  const joined = spans.map((s) => s.text).join(' ');
  const events: Event[] = [],
    implicit: Event[] = [];
  for (const e of d.events) {
    const named = !!locate(e.text);
    if (
      !named &&
      (scope.kind !== 'client' ||
        e.kind === 'mn.question' ||
        !(title || declared || narrative.length) ||
        competitors.some((l) => l.locate(e.text)))
    )
      continue;
    const words = workTerms(strip(e.text), ' ', joined);
    if (!specific(words)) continue;
    const anchor = spans
      .map((s) => ({ clause: s.i, terms: words.filter((w) => includes(s.text, w)) }))
      .filter((t) => specific(t.terms))
      .sort((a, b) => b.terms.length - a.terms.length)[0];
    if (anchor) (named ? events : implicit).push({ named, id: e.id, kind: e.kind, ...anchor });
  }
  const acts = events.filter((e) => e.kind !== 'mn.question'),
    asks = events.filter((e) => e.kind === 'mn.question');
  const goal =
    declared ||
    (scope.kind === 'client' &&
      acts.some((a) => narrative.some((t) => specific(a.terms.filter((w) => includes(t, w))))));
  // Legacy action lists often omit a party named in the question. Require
  // both pieces of evidence to lead back to the same work in the transcript.
  if (!acts.length && (title || goal)) {
    for (const act of implicit) {
      const question = asks.find((q) => specific(q.terms.filter((t) => act.terms.includes(t))));
      if (!question) continue;
      acts.push(act);
      asks.splice(asks.indexOf(question), 1);
      asks.unshift(question);
      break;
    }
  }
  const paired = acts.some((a) => asks.some((q) => q.terms.some((term) => a.terms.includes(term))));
  // Repeated extracts never add votes. Count separate kinds of support.
  const channels =
    Number(title) +
    Number(goal) +
    Number(acts.some((e) => e.kind === 'mn.decision')) +
    Number(acts.some((e) => e.kind === 'mn.commitment')) +
    Number(asks.length > 0);
  return { d, scope, title, canonicalTitle, goal, acts, asks, channels, paired, spans };
}

type Evidence = NonNullable<ReturnType<typeof assess>>;
function choose(rows: Evidence[], kind: BusinessScope['kind']) {
  const candidates = rows.filter((r) => r.scope.kind === kind).sort((a, b) => b.channels - a.channels);
  const [leader, rival] = candidates;
  if (!leader || leader.channels < 2 || leader.channels === rival?.channels || leader.spans.length < 2)
    return;
  if (kind === 'project' && candidates.slice(1).some((t) => t.goal || t.title || t.acts.length)) return;
  if (!(leader.title || leader.goal || leader.paired)) return;
  return leader;
}

export function sourceMandates(
  ws: string,
  input: Entry[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  protectedNames: string[],
  ranks: ReadonlyMap<string, string>,
  first: boolean,
) {
  if (!ws) return [];
  const labels = directory(catalog, protectedNames);
  const docs = input
    .filter((m) => m.workspace === ws && m.when && m.text.trim())
    .map(prepare)
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  const chosen = docs.flatMap((d) => {
    const candidates = labels.flatMap((l) => (l.locate(d.body) ? (assess(d, l, labels) ?? []) : []));
    return (['client', 'project'] as const).flatMap((kind) => {
      const e = choose(candidates, kind);
      if (!e || e.scope.status !== 'active' || deny.has(d.id + ':' + e.scope.id)) return [];
      // A competing project can still have a goal but no positive body evidence.
      if (
        kind === 'project' &&
        (!e.canonicalTitle ||
          !e.acts.length ||
          ranks.get(d.id) !== e.scope.id ||
          labels.some(
            (l) =>
              l.scope.kind === kind && l.scope !== e.scope && [d.title, ...d.goals].some((g) => l.locate(g)),
          ))
      )
        return [];
      return [e];
    });
  });
  const links: Link[] = [];
  for (const e of chosen) {
    const { d, scope } = e;
    const event = e.acts[0] ?? e.asks[0];
    if (!event) continue;
    const trace = {
      meeting: d.id,
      scope: scope.id,
      clauses: [...new Set([event.clause, ...e.spans.map((s) => s.i)])].slice(0, 2),
    };
    if (e.acts.length) {
      const evidence = [...e.acts.slice(0, 3), ...e.asks.slice(0, 1)];
      links.push({
        ...trace,
        nodes: evidence.map((t) => t.id),
        clauses: [...new Set([...trace.clauses, ...evidence.map((t) => t.clause)])],
      });
      continue;
    }
    // The prior must supply its own action. Never propagate an inferred link.
    for (const p of chosen) {
      if (
        p.scope !== scope ||
        p.d.family === d.family ||
        compact(p.d.body) === compact(d.body) ||
        (first && p.d.when >= d.when)
      )
        continue;
      const pair = e.asks.flatMap((q) =>
        p.acts
          .filter((a) => a.named && specific(a.terms.filter((t) => q.terms.includes(t))))
          .map((a) => ({ a, q })),
      )[0];
      if (!pair) continue;
      links.push({
        ...trace,
        clauses: [...new Set([pair.q.clause, ...trace.clauses])].slice(0, 2),
        nodes: [pair.q.id],
        prior: p.d.id,
        priorNode: pair.a.id,
      });
      break;
    }
  }
  return links;
}
