import { eligibleSubject, meetingFamilies } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { sourceLocator } from '../../../src/modules/meeting-notes/scope/actionSources.js';
import type { Sample } from './stageParticipation.js';

type Source = Pick<Sample, 'workspace' | 'docs' | 'runs' | 'receipts' | 'statements' | 'facts'>;
const clean = (s: string) =>
  s
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .normalize('NFKC')
    .toLowerCase()
    .trim();
const compact = (s: string) => clean(s).replace(/\s+/g, '');
const day = (s: string) => Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

// A maximal repeat must have more than one possible left and right context.
// Extend only repeated spans. Treat Latin identifiers as indivisible units.
export function repeatedNames(text: string) {
  const words = new Map<string, number>();
  const segments = clean(text).match(/[\p{L}\p{N}]+/gu) ?? [];
  type Position = { parts: string[]; i: number };
  const heads = new Map<string, Position[]>();
  for (const part of segments) {
    const parts = part.match(/[a-z0-9]+|./gu) ?? [];
    parts.forEach((token, i) => {
      const group = heads.get(token) ?? [];
      group.push({ parts, i });
      heads.set(token, group);
    });
  }
  function visit(name: string, depth: number, positions: Position[]) {
    if (positions.length < 2 || name.length > 18) return;
    const next = new Map<string, Position[]>();
    const left = new Set<string>();
    let end = false;
    for (const pos of positions) {
      const { parts, i } = pos;
      left.add(parts[i - 1] ?? '');
      const c = parts[i + depth];
      if (!c) {
        end = true;
        continue;
      }
      const sub = next.get(c) ?? [];
      sub.push(pos);
      next.set(c, sub);
    }
    if (left.size > 1 && next.size + Number(end) > 1 && eligibleSubject(name, name)) {
      let last: string[] | undefined,
        until = 0,
        n = 0;
      for (const { parts, i } of positions) {
        if (parts === last && i < until) continue;
        last = parts;
        until = i + depth;
        n++;
      }
      if (n >= 2) words.set(name, n);
    }
    for (const [c, group] of next) if (group.length > 1) visit(name + c, depth + 1, group);
  }
  for (const [c, group] of heads) if (group.length > 1) visit(c, 1, group);
  return words;
}
type Typed = { name: string; kind: 'client' | 'project' };
type Proof = Typed & { entity: string; fact: string; action: string; source: string };
type Row = {
  meeting: string;
  raw: string[];
  shared: string[];
  typed: Typed[];
  proven: Proof[];
  combined: (string | Typed)[];
};
// Take the same five slots as either individual source. A Stage classification
// is retained even if the same word also appears among untyped repeats.
function combine(typed: Typed[], shared: string[]) {
  const votes = new Map<string, { choice: Typed | string; score: number }>();
  for (const list of [typed, shared]) {
    list.slice(0, 5).forEach((choice, i) => {
      const key = typeof choice === 'string' ? choice : choice.name;
      const entry = votes.get(key) ?? { choice, score: 0 };
      entry.score += 1 / (1 + i);
      votes.set(key, entry);
    });
  }
  return [...votes.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((e) => e.choice);
}
export function emergingNames(input: Source) {
  const { workspace } = input;
  if (!workspace) throw Error('workspace required');
  const docs = input.docs
    .filter((d) => d.workspace === workspace)
    .map((d) => ({ ...d, text: clean(d.text) }));
  const byId = new Map(docs.map((d) => [d.id, d]));
  if (byId.size !== docs.length) throw Error('duplicate document');
  const families = meetingFamilies(docs, new Map(docs.map((d) => [d.id, d.family ?? d.id])));
  const locators = new Map(
    input.docs.filter((d) => d.workspace === workspace).map((d) => [d.id, sourceLocator(d.text)]),
  );
  const facts = input.facts.flatMap((f) => {
    const doc = byId.get(f.meetingId);
    if (
      !doc ||
      !doc.when ||
      f.workspaceId !== workspace ||
      !f.id ||
      !f.name ||
      !f.entity ||
      !f.quote ||
      !f.createdAt ||
      f.createdAt < doc.when ||
      !['company', 'organization', 'project'].includes(f.entityType) ||
      !eligibleSubject(f.name, clean(f.quote), f.quote) ||
      !locators.get(doc.id)!(f.quote, f.turns)
    )
      return [];
    return [
      {
        doc,
        f,
        name: clean(f.name),
        kind: f.entityType === 'project' ? ('project' as const) : ('client' as const),
      },
    ];
  });
  const actions = input.statements.filter((a) => {
    const doc = byId.get(a.meeting);
    return !!(
      doc &&
      doc.when &&
      a.workspace === workspace &&
      a.at &&
      a.at >= doc.when &&
      a.key &&
      a.quote &&
      (a.kind === 'commitment' || a.kind === 'decision') &&
      locators.get(doc.id)!(a.quote, a.turns)
    );
  });
  const counts = new Map(docs.map((d) => [d.id, repeatedNames(d.text)]));
  const index = new Map<string, Set<string>>();
  for (const [id, words] of counts)
    for (const name of words.keys()) {
      const group = index.get(name) ?? new Set<string>();
      group.add(id);
      index.set(name, group);
    }
  function query(q: (typeof docs)[number], first: boolean): Row[] {
    const cutoff = input.runs.get(q.id);
    const analyzed = !!(q.when && cutoff && cutoff >= q.when);
    if (first && (!q.when || (!input.receipts.has(q.id) && !analyzed))) return [];
    const earlier = new Set(
      docs
        .filter(
          (d) =>
            families.get(d.id) !== families.get(q.id) &&
            (!first || (d.when && d.when < q.when && day(d.day) && day(q.day) && d.day < q.day)),
        )
        .map((d) => d.id),
    );
    const peers = new Set([...earlier].map((id) => families.get(id)!)).size;
    const own = actions.filter((a) => a.meeting === q.id && (!first || (analyzed && a.at <= cutoff!)));
    const count = counts.get(q.id)!;
    const rates = new Map<string, { support: number; score: number }>();
    function rate(name: string) {
      if (!rates.has(name)) {
        const support = new Set(
          [...(index.get(name) ?? [])].filter((id) => earlier.has(id)).map((id) => families.get(id)!),
        ).size;
        const n = count.get(name) ?? 1;
        // Reward concentration in this meeting, discount ubiquitous phrases.
        const score = (n - 1) * Math.log2(1 + [...name].length) * Math.log2((peers + 2) / (support + 1));
        rates.set(name, { support, score });
      }
      return rates.get(name)!;
    }
    const order = (a: string, b: string) => rate(b).score - rate(a).score || a.localeCompare(b);
    const raw = [...count.keys()].sort(order);
    const shared = raw.filter((n) => rate(n).support);
    const observed = new Map<string, typeof facts>();
    for (const item of facts) {
      const { doc, f, name } = item;
      if (
        doc.id === q.id
          ? first && (!analyzed || f.createdAt > cutoff!)
          : !earlier.has(doc.id) || (first && f.createdAt >= q.when)
      )
        continue;
      if (!q.text.includes(name)) continue;
      const group = observed.get(name) ?? [];
      group.push(item);
      observed.set(name, group);
    }
    const typed: Typed[] = [],
      proven: Proof[] = [];
    for (const [name, rows] of observed) {
      const { kind, f } = rows[0];
      if (
        rows.some((r) => r.f.entity !== f.entity || r.kind !== kind) ||
        [...observed.keys()].some((other) => other !== name && other.includes(name))
      )
        continue;
      if (!eligibleSubject(name, q.text)) continue;
      typed.push({ name, kind });
      for (const a of own) {
        if (!eligibleSubject(name, clean(a.quote), a.quote)) continue;
        const witness = rows.find((r) => r.doc.id !== q.id && compact(r.f.quote) !== compact(a.quote));
        if (!witness) continue;
        proven.push({
          name,
          kind,
          entity: witness.f.entity,
          source: witness.doc.id,
          fact: witness.f.id,
          action: a.key,
        });
        break;
      }
    }
    typed.sort((a, b) => order(a.name, b.name));
    return [
      {
        meeting: q.id,
        combined: combine(typed, shared),
        raw: raw.slice(0, 5),
        shared: shared.slice(0, 5),
        typed: typed.slice(0, 5),
        proven,
      },
    ];
  }
  return { first: docs.flatMap((d) => query(d, true)), back: docs.flatMap((d) => query(d, false)) };
}
