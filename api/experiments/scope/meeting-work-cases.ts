import {
  workIndex,
  workEvidence,
  priorEvidence,
  type WorkInput,
} from '../../src/modules/meeting-notes/scope/stageWork.js';
import { passageIndex, previewArms, retention, auditSelection } from './meeting-preview.js';
import { freezeStack } from '../../scripts/knowledge/meeting-stack.js';
type Base = Parameters<typeof freezeStack>[0];
type Input = WorkInput &
  Pick<Base, 'refs'> & { links?: { workspace: string; meeting: string; prior: string; target: string }[] };
type Encoder = (texts: string[]) => Promise<number[][][]>;
type Vector = number[];
function dot(a: Vector, b: Vector) {
  let score = 0;
  for (let i = 0; i < a.length; i++) score += a[i] * b[i];
  return score;
}
function nearest(a: Vector[], b: Vector[]) {
  let best = -Infinity;
  for (const x of a) for (const y of b) best = Math.max(best, dot(x, y));
  return best;
}
const counts = () => ({ total: 0, one: 0, five: 0 });
export async function workRetrieval(input: WorkInput, encode: Encoder) {
  const visible = input.docs.filter((d) => d.workspace === input.workspace);
  const prepare = workIndex(input);
  const texts = new Map<string, number>();
  function index(s: string) {
    if (!texts.has(s)) texts.set(s, texts.size);
    return texts.get(s)!;
  }
  const docs = visible.map((d) => {
    const facts = workEvidence(d);
    const fallback = workEvidence({ ...d, nodes: [] });
    const register = (f: (typeof facts)[number]) => index([f.claim, f.quote].filter(Boolean).join(' '));
    const positions = new Map([...facts, ...fallback].map((f) => [f, register(f)]));
    return { d, facts, fallback, positions, goal: index([d.title, ...d.goals].join(' ').slice(0, 420)) };
  });
  const v = texts.size ? await encode([...texts.keys()]) : [];
  if (v.length !== texts.size || new Set(v.flat().map((r) => r.length)).size > 1)
    throw Error('invalid encoder batch');
  const vectors = (r: (typeof docs)[number], before?: string) => {
    const rows = before === undefined ? r.facts : priorEvidence(input, r.facts, r.fallback, before);
    return rows.flatMap((f) => v[r.positions.get(f)!]);
  };
  function packets(first: boolean) {
    return docs.map((t) => {
      const query = vectors(t);
      const candidates = docs
        .filter((s) => s.d.id !== t.d.id && (!first || !!(s.d.when && s.d.when < t.d.when)))
        .map((s) => {
          const source = vectors(s, first ? t.d.when : undefined);
          return {
            id: s.d.id,
            when: s.d.when,
            distance: Math.abs(Date.parse(t.d.when) - Date.parse(s.d.when)),
            work: nearest(query, source),
            goal: nearest(v[t.goal], source),
          };
        });
      const order = (view: 'recent' | 'goal' | 'work') =>
        candidates
          .filter((s) => view === 'recent' || Number.isFinite(s[view]))
          .sort(
            (a, b) =>
              (view === 'recent' ? a.distance - b.distance : b[view] - a[view]) ||
              b.when.localeCompare(a.when) ||
              a.id.localeCompare(b.id),
          )
          .map((s) => s.id);
      const work = order('work'),
        goal = order('goal'),
        recent = order('recent');
      // Round-robin without any score weights. workIndex removes repeated families.
      const joint = recent.flatMap((id, i) => [work[i], goal[i], id].filter(Boolean));
      const packet = (ranked: string[]) => prepare(t.d.id, t.facts.length ? ranked : [], first);
      return {
        target: t.d,
        work: packet(work),
        goal: packet(goal),
        recent: packet(recent),
        joint: packet(joint),
      };
    });
  }
  // Rank one counterpart per independent meeting for a single proposed deliverable.
  const byId = new Map(docs.map((d) => [d.d.id, d]));
  function byFact(first: boolean) {
    return (meeting: string, key: string) => {
      const target = byId.get(meeting);
      const fact = target?.facts.find((f) => f.key === key);
      if (!target || !fact) return [];
      const query = v[target.positions.get(fact)!];
      const ranked = docs
        .flatMap((s) => {
          if (s === target || (first && (!s.d.when || s.d.when >= target.d.when))) return [];
          const facts = first ? priorEvidence(input, s.facts, s.fallback, target.d.when) : s.facts;
          const best = facts
            .map((f) => ({ meeting: s.d.id, key: f.key, score: nearest(query, v[s.positions.get(f)!]) }))
            .sort((a, b) => b.score - a.score)[0];
          return best && Number.isFinite(best.score) ? [best] : [];
        })
        .sort((a, b) => b.score - a.score || a.meeting.localeCompare(b.meeting));
      const allowed = new Set(
        prepare(
          meeting,
          ranked.map((r) => r.meeting),
          first,
        ).eligible,
      );
      return ranked.filter((r) => allowed.has(r.meeting));
    };
  }
  return {
    packets,
    byFact,
    ranked: (first: boolean) => new Map(packets(first).map((t) => [t.target.id, t.joint.eligible])),
    stats: {
      size: docs.length,
      stage: docs.filter((t) => t.facts.some((f) => f.kind !== 'excerpt')).length,
      withoutFacts: docs.filter((t) => !t.facts.length).length,
    },
  };
}
export async function workCaseStudy(input: Input, encode: Encoder) {
  const { stats, packets } = await workRetrieval(input, encode);
  const visible = input.docs.filter((d) => d.workspace === input.workspace);
  const { score, refs, active } = freezeStack({ ...input, roots: new Set<string>() }, [], false);
  const byId = new Map(visible.map((d) => [d.id, d]));
  const links = [
    ...new Map(
      (input.links ?? [])
        .filter((e) => e.workspace === input.workspace && byId.has(e.meeting) && byId.has(e.prior))
        .map((e) => [JSON.stringify([e.meeting, e.prior, e.target]), e]),
    ).values(),
  ];
  const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const labels = new Map(visible.map((d) => [d.id, refs.filter((r) => r.meetingId === d.id)]));
  const passages = await passageIndex(input, encode, nearest);
  async function replay(first: boolean) {
    const base = packets(first);
    const arms = await previewArms(
      input,
      base.map((t) => t.joint),
      encode,
      nearest,
    );
    const rows = base.map((row, i) => ({ ...row, ...arms[i], ...passages(row.joint) }));
    // No historical label is used to construct or rank a case. Read them only after freezing all packets.
    // This is the reach of the evidence supply, not model precision. Do not send additional cases.
    const limits = [5, 10, 20, Infinity];
    const budget = { any: limits.map(() => 0), project: limits.map(() => 0), client: limits.map(() => 0) };
    for (const { target, joint } of rows) {
      for (const kind of ['any', 'project', 'client'] as const) {
        const truth = new Set(
          labels
            .get(target.id)!
            .filter((t) => kind === 'any' || t.kind === kind)
            .map((t) => t.scopeId),
        );
        const rank = joint.eligible.findIndex((id) => labels.get(id)!.some((t) => truth.has(t.scopeId)));
        if (rank >= 0)
          limits.forEach((limit, i) => {
            if (rank < limit) budget[kind][i]++;
          });
      }
    }
    function evaluate(
      view: 'recent' | 'goal' | 'work' | 'joint' | 'prefix' | 'spread' | 'fixed' | 'focus' | 'layered',
    ) {
      const direct = retention();
      const proof = { total: links.length, source: 0, node: 0, excerpt: 0 };
      const any = counts(),
        project = counts(),
        client = counts(),
        beforeDirectory = counts();
      const picks: ReturnType<typeof freezeStack>['kept'] = new Map();
      let withPrior = 0,
        withStagePrior = 0,
        emptyDirectory = 0;
      for (const row of rows) {
        const d = row.target,
          packet = row[view];
        const sources = [...new Set([...packet.sources.values()].map((s) => s.meeting))].filter(
          (id) => id !== d.id,
        );
        for (const edge of links) {
          if (edge.meeting !== d.id) continue;
          const quote = byId.get(edge.prior)!.nodes.find((n) => n.key === edge.target)?.quote;
          if (view === 'prefix' || view === 'spread')
            auditSelection(direct, row.joint, packet, view, edge, quote);
          if (view === 'layered') auditSelection(direct, row.layered, packet, 'prefix', edge, quote);
          if (view === 'focus' || view === 'fixed')
            auditSelection(direct, row.fixed, packet, 'prefix', edge, quote);
          if (!sources.includes(edge.prior)) continue;
          proof.source++;
          const candidates = [...packet.sources.values()].filter((x) => x.meeting === edge.prior);
          if (candidates.some((x) => x.fact.key === edge.target)) proof.node++;
          else {
            if (
              quote &&
              norm(quote) &&
              candidates.some((x) => x.fact.kind === 'excerpt' && norm(x.fact.quote).includes(norm(quote)))
            )
              proof.excerpt++;
          }
        }
        if (sources.length) withPrior++;
        if (!packet.request.catalog.length) emptyDirectory++;
        if (packet.request.history.some((h) => h.facts.some((f) => f.kind !== 'excerpt'))) withStagePrior++;
        const expected = labels.get(d.id)!;
        const inTime = (at?: string) => !first || !!(at && at < d.when);
        function check(stats: ReturnType<typeof counts>, truth: typeof expected) {
          if (!truth.length) return;
          stats.total++;
          const shared = (id: string) =>
            labels.get(id)!.some((x) => truth.some((t) => t.scopeId === x.scopeId));
          if (sources.length && shared(sources[0])) stats.one++;
          if (sources.some(shared)) stats.five++;
        }
        check(any, expected);
        check(
          project,
          expected.filter((t) => t.kind === 'project'),
        );
        check(
          client,
          expected.filter((t) => t.kind === 'client'),
        );
        if (first && expected.every((t) => !inTime(active.get(t.scopeId)?.createdAt)))
          check(beforeDirectory, expected);
        if (!sources.length) continue;
        // Negative control only: copy a uniquely labelled source, without model adjudication.
        const prior = labels
          .get(sources[0])!
          .filter((t) => inTime(t.boundAt) && inTime(active.get(t.scopeId)?.createdAt));
        if (prior.length !== 1 || !packet.allowed(prior[0].scopeId)) continue;
        const scope = active.get(prior[0].scopeId)!;
        picks.set(d.id, [{ kind: scope.kind, id: scope.id, novel: false }]);
      }
      return {
        ...(['prefix', 'spread', 'focus', 'fixed', 'layered'].includes(view) ? { direct } : {}),
        links: proof,
        withPrior,
        withStagePrior,
        emptyDirectory,
        any,
        project,
        client,
        beforeDirectory,
        proposals: score(picks),
      };
    }
    return {
      budget,
      recent: evaluate('recent'),
      goal: evaluate('goal'),
      work: evaluate('work'),
      joint: evaluate('joint'),
      prefix: evaluate('prefix'),
      spread: evaluate('spread'),
      fixed: evaluate('fixed'),
      focus: evaluate('focus'),
      layered: evaluate('layered'),
    };
  }
  return { ...stats, first: await replay(true), back: await replay(false) };
}
