import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';

export type Feedback = {
  meetingId: string;
  scopeId: string;
  at: string;
  signal: 'confirmed' | 'recorded' | 'rejected' | 'automatic' | 'direct';
};
export type ProfileCandidate = {
  scopeId: string;
  action: 'bind' | 'review';
  sources: string[];
  counterexample?: string;
  score: number;
  agreement: number;
  margin: number;
};
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
function words(items: string[]) {
  return new Set(
    [...segmenter.segment(norm(items.join(' ')))]
      .filter((w) => w.isWordLike && w.segment.length >= 2 && /\p{L}/u.test(w.segment))
      .map((w) => w.segment),
  );
}
function describe(m: BusinessMeeting) {
  const actions = m.nodes.filter((n) => n.kind === 'mn.commitment' && n.actor);
  const decisions = m.nodes.filter((n) => n.kind === 'mn.decision');
  const goals = words([m.title, ...m.goals, ...decisions.map((n) => n.text)]);
  const jobs = words(actions.map((n) => n.text));
  const roles = new Set(actions.map((n) => n.actor!));
  const actors = new Set(
    actions.filter((n) => decisions.some((d) => d.key === n.decision)).map((n) => n.actor!),
  );
  const topic = words(
    m.nodes.filter((n) => n.kind === 'mn.question' || n.kind === 'mn.judgment').map((n) => n.text),
  );
  const text = norm(m.text);
  const fact = norm([...m.goals, ...decisions.map((n) => n.text), ...actions.map((n) => n.text)].join('\n'));
  const excluded = (text + '\n' + fact + '\n' + norm(m.title))
    .split(/[。!?;\n]/)
    .filter((t) => /无关|举例|仅提及|不属于|不归属|排除|不参与|不涉及|备选/.test(t));
  return {
    m,
    goals,
    jobs,
    topic,
    actors,
    roles,
    text,
    fact,
    excluded,
    fingerprint: m.family ?? text.replace(/\s+/g, ''),
    all: new Set([...goals, ...jobs, ...topic]),
  };
}
type Doc = ReturnType<typeof describe>;
type Group = { doc: Doc; approvals: Map<string, Feedback['signal']>; rejected: Set<string> };
function earlier(
  target: Doc,
  docs: Map<string, Doc>,
  scopes: Map<string, BusinessScope>,
  events: Feedback[],
  deny: ReadonlySet<string>,
) {
  const groups = new Map<string, Group>();
  for (const e of events) {
    if (!e.at || e.at >= target.m.when || e.signal === 'automatic' || !scopes.has(e.scopeId)) continue;
    const p = docs.get(e.meetingId);
    if (
      !p?.m.when ||
      p.m.when >= target.m.when ||
      p.m.id === target.m.id ||
      !p.fingerprint ||
      p.fingerprint === target.fingerprint
    )
      continue;
    if (!groups.has(p.fingerprint))
      groups.set(p.fingerprint, { doc: p, approvals: new Map(), rejected: new Set() });
    const g = groups.get(p.fingerprint)!;
    if (p.m.id < g.doc.m.id) g.doc = p;
    if (e.signal === 'rejected') g.rejected.add(e.scopeId);
    else if (!deny.has(e.meetingId + ':' + e.scopeId) && g.approvals.get(e.scopeId) !== 'confirmed')
      g.approvals.set(e.scopeId, e.signal);
  }
  for (const g of groups.values()) {
    const projects = [...g.approvals.keys()].filter((id) => scopes.get(id)?.kind === 'project');
    if (projects.length > 1) for (const id of projects) g.approvals.delete(id);
    for (const id of g.rejected) g.approvals.delete(id);
  }
  return [...groups.values()];
}
// Recompute frequencies inside each target's time boundary. Actors count only in their execution role.
function compareWith(target: Doc, rows: Group[]) {
  const df = new Map<string, number>();
  for (const { doc } of rows) for (const t of doc.all) df.set(t, (df.get(t) ?? 0) + 1);
  const weights = new Map([...df].map(([k, n]) => [k, 1 + Math.log((1 + rows.length) / (1 + n))]));
  function overlap(a: Set<string>, b: Set<string>) {
    let mass = 0,
      common = 0,
      hits = 0;
    for (const t of a) {
      const weight = weights.get(t) ?? 1;
      mass += weight;
      if (b.has(t)) {
        hits++;
        common += weight;
      }
    }
    for (const t of b) mass += weights.get(t) ?? 1;
    return { hits, score: mass ? (2 * common) / mass : 0 };
  }
  return (p: Doc) => {
    const goal = overlap(target.goals, p.goals);
    const action = overlap(target.jobs, p.jobs);
    const topic = overlap(target.topic, p.topic);
    const actor = [...target.roles].some((id) => p.roles.has(id));
    const execution = [...target.actors].some((id) => p.actors.has(id));
    const edge =
      target.m.links.has(p.m.id) &&
      p.m.nodes.some(
        (n) =>
          n.kind === 'mn.commitment' &&
          n.actor &&
          target.roles.has(n.actor) &&
          (target.m.targets?.has(n.key) || (!!n.decision && target.m.targets?.has(n.decision))),
      );
    const score =
      0.48 * goal.score +
      0.27 * action.score +
      0.1 * topic.score +
      (execution ? 0.11 : actor ? 0.05 : 0) +
      (edge ? 0.16 : 0);
    return { score, goal, action, edge, actor, execution };
  };
}
type Match = ReturnType<ReturnType<typeof compareWith>> & { id: string; signal: Feedback['signal'] };
function rank(target: Doc, s: BusinessScope, positive: Match[], negative: Match[], names: string[]) {
  if (!positive.length || !names.length || names.some((n) => target.excluded.some((t) => t.includes(n))))
    return;
  const named = names.some((n) => target.text.includes(n) && target.fact.includes(n));
  const strongest = (a: Match, b: Match) => b.score - a.score || a.id.localeCompare(b.id);
  const sources = positive.sort(strongest).slice(0, 3);
  const counter = negative.sort(strongest)[0];
  const weighted = sources.map(
    (r) => r.score * (r.signal === 'confirmed' ? 1 : r.signal === 'direct' ? 0.8 : 0.9),
  );
  const score =
    0.55 * weighted[0] +
    0.3 * (weighted[1] ?? 0) +
    0.15 * (weighted[2] ?? 0) -
    (counter?.score ?? 0) * 0.55 +
    (named ? 0.08 : 0);
  const agreement = sources.filter(
    (r) => r.goal.hits >= 2 && (r.edge || r.action.hits >= 2) && r.score >= 0.18,
  ).length;
  const clear = !counter || counter.score < 0.85 * (sources[1]?.score ?? 0);
  const sameTask =
    sources.filter((r) => r.execution && r.action.hits >= 2 && r.action.score >= 0.2).length >= 2;
  const grounded =
    s.kind === 'client' ? named : named || sameTask || sources.filter((r) => r.edge).length >= 2;
  const bind = clear && grounded && agreement >= 2 && score >= 0.23 && target.roles.size > 0;
  return {
    scopeId: s.id,
    action: bind ? ('bind' as const) : ('review' as const),
    sources: sources.map((s) => s.id),
    score,
    agreement,
    margin: 0,
    counterexample: counter?.id,
  };
}
// Per-workspace replay. Feedback is supplied separately, so the caller can mask whole holdout families.
export function scopeProfiles(
  meetings: BusinessMeeting[],
  catalog: BusinessScope[],
  feedback: Feedback[],
  deny: ReadonlySet<string>,
) {
  const docs = new Map(meetings.map((m) => [m.id, describe(m)]));
  const scopes = new Map(catalog.filter((s) => s.status === 'active').map((s) => [s.id, s]));
  const all = catalog.map((s) => ({ id: s.id, labels: new Set([s.name, ...(s.aliases ?? [])].map(norm)) }));
  const names = new Map(
    all.map((s) => [
      s.id,
      [...s.labels].filter(
        (n) => n.length >= 2 && !all.some((other) => other.id !== s.id && other.labels.has(n)),
      ),
    ]),
  );
  const results = new Map<string, ProfileCandidate[]>();
  for (const target of docs.values()) {
    const rows = earlier(target, docs, scopes, feedback, deny);
    const compare = compareWith(target, rows);
    const matches = new Map<string, { yes: Match[]; no: Match[] }>();
    for (const row of rows) {
      const common = compare(row.doc);
      if (!common.goal.hits && !common.action.hits) continue;
      for (const id of new Set([...row.approvals.keys(), ...row.rejected])) {
        if (!matches.has(id)) matches.set(id, { yes: [], no: [] });
        const isNegative = row.rejected.has(id);
        matches
          .get(id)!
          [
            isNegative ? 'no' : 'yes'
          ].push({ ...common, id: row.doc.m.id, signal: isNegative ? 'rejected' : row.approvals.get(id)! });
      }
    }
    const candidates: ProfileCandidate[] = [];
    for (const [id, items] of matches) {
      if (deny.has(target.m.id + ':' + id)) continue;
      const candidate = rank(target, scopes.get(id)!, items.yes, items.no, names.get(id)!);
      if (candidate) candidates.push(candidate);
    }
    candidates.sort((a, b) => b.score - a.score || a.scopeId.localeCompare(b.scopeId));
    const projects = candidates.filter((c) => scopes.get(c.scopeId)?.kind === 'project');
    for (const p of projects) {
      p.margin = p.score - (projects.find((x) => x !== p)?.score ?? 0);
      if (p.margin < 0.05) p.action = 'review';
    }
    results.set(target.m.id, candidates);
  }
  return results;
}

type Proposal = { meeting: string; scope: string; reason: string };
export function applyProfiles(
  base: Proposal[],
  profiles: Map<string, ProfileCandidate[]>,
  catalog: BusinessScope[],
  recall: ReadonlyMap<string, { scopeId: string } | undefined>,
) {
  const plan = [...base];
  const active = new Map(catalog.filter((s) => s.status === 'active').map((s) => [s.id, s.kind]));
  for (const [meeting, candidates] of profiles)
    for (const choice of candidates) {
      const scope = choice.scopeId;
      if (choice.action !== 'bind' || !active.has(scope)) continue;
      const existing = plan.filter((t) => t.meeting === meeting);
      if (existing.some((t) => t.scope === scope)) continue;
      if (
        active.get(scope) === 'project' &&
        (recall.get(meeting)?.scopeId !== scope || existing.some((t) => active.get(t.scope) === 'project'))
      )
        continue;
      plan.push({ meeting, scope, reason: 'profile' });
    }
  return plan;
}
