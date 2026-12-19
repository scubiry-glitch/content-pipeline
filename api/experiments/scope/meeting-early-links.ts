import { freezeStack } from '../../scripts/knowledge/meeting-stack.js';

type Input = Parameters<typeof freezeStack>[0];
type Doc = Input['docs'][number];
const family = (d: Doc) => d.family || d.id;
const measure = () => ({ offered: 0, shared: 0, different: 0, unknown: 0 });
const empty = () => ({
  late: 0,
  prior: 0,
  repeated: 0,
  recent: 0,
  reachable: 0,
  retained: 0,
  gained: 0,
  lost: 0,
  one: 0,
  five: 0,
  chain: measure(),
  pair: measure(),
});

// Freeze the order of earlier independent meetings before consulting any
// labels. A triangle also requires an edge formed at the second arrival.
export function earlyLinks(
  input: Input,
  weight: (a: string, b: string) => number,
  onShared?: (target: string, source: string, created: (string | undefined)[]) => void,
) {
  const { docs, active, refs } = freezeStack(input, [], true);
  const ordered = [...docs.values()]
    .filter((d) => d.when)
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  const first = new Map<string, Doc>();
  const best = new Map<string, string>();
  const frozen = ordered.map((target) => {
    const prior = [...first.values()].filter((d) => family(d) !== family(target) && d.when < target.when);
    const recent = prior.at(-1)?.when === prior.at(-2)?.when ? undefined : prior.at(-1);
    const list = prior
      .map((d) => ({ d, value: weight(target.id, d.id) }))
      .filter((t) => t.value > 0)
      .sort((a, b) => b.value - a.value);
    const take = (k: number) =>
      list
        .slice(0, k)
        .filter((x) => !list[k] || Math.abs(x.value - list[k].value) > 1e-9)
        .map((t) => t.d);
    const one = take(1)[0];
    const [a, b] = take(2);
    const chain = one && a && b && (best.get(a.id) === b.id || best.get(b.id) === a.id) ? [a, b] : [];
    if (one) best.set(target.id, one.id);
    if (!first.has(family(target))) first.set(family(target), target);
    return { target, prior, recent, one, five: take(5), chain, positive: list.map((t) => t.d) };
  });
  const result = { any: empty(), project: empty(), client: empty() };
  for (const kind of ['project', 'client', 'any'] as const) {
    const rows = new Map(
      ordered.map((d) => [
        d.id,
        new Set(
          refs
            .filter((r) => r.meetingId === d.id && (kind === 'any' || r.kind === kind))
            .map((r) => r.scopeId),
        ),
      ]),
    );
    const stats = result[kind];
    for (const { target, prior, recent, one, five, chain, positive } of frozen) {
      const expected = [...rows.get(target.id)!];
      if (
        !expected.length ||
        expected.some((s) => {
          const at = active.get(s)?.createdAt;
          return at && at < target.when;
        })
      )
        continue;
      stats.late++;
      const overlap = (d: Doc) => expected.some((s) => rows.get(d.id)!.has(s));
      if (prior.some(overlap)) stats.prior++;
      if (expected.some((s) => prior.filter((d) => rows.get(d.id)!.has(s)).length >= 2)) stats.repeated++;
      if (positive.some(overlap)) stats.reachable++;
      const was = recent && overlap(recent);
      const now = one && overlap(one);
      if (was) stats.recent++;
      if (now) stats.one++;
      if (now && one && kind === 'any')
        onShared?.(target.id, one.id, expected.map((s) => active.get(s)?.createdAt));
      if (was) stats[now ? 'retained' : 'lost']++;
      else if (now) stats.gained++;
      if (five.some(overlap)) stats.five++;
      const grade = (sources: Doc[], out: ReturnType<typeof measure>) => {
        if (!sources.length) return;
        out.offered++;
        if (sources.some((d) => !rows.get(d.id)!.size)) out.unknown++;
        else if (expected.some((s) => sources.every((d) => rows.get(d.id)!.has(s)))) out.shared++;
        else out.different++;
      };
      grade(chain, stats.chain);
      if (one) grade([one], stats.pair);
    }
  }
  return result;
}
