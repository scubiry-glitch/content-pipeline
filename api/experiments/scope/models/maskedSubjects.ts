import type { StageEndpoint } from '../../../src/modules/content-library/index.js';
import { sourceLocator } from '../../../src/modules/meeting-notes/scope/actionSources.js';
import { eligibleSubject, meetingFamilies } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import type { BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';

type Doc = { workspace: string; id: string; when: string; day: string; family?: string; text: string };
export type MaskInput = {
  workspace: string;
  docs: Doc[];
  catalog: (BusinessScope & { workspace: string; createdAt?: string })[];
  facts: StageEndpoint[];
  feedback?: {
    workspace: string;
    meetingId: string;
    scopeId: string;
    kind: string;
    boundAt?: string;
    confirmed?: boolean;
  }[];
  receipts: ReadonlySet<string>;
  runs: ReadonlyMap<string, string>;
  reservations: { name: string; owner: string | null }[];
  deny: ReadonlySet<string>;
};
type Identity = { name: string; kind: BusinessScope['kind']; scope?: string; stage: boolean };
type Trial = {
  meeting: string;
  literal: { meeting: string; scope: string } | { meeting: string; kind: Identity['kind']; name: string };
  mentions: number;
  alternatives: number;
  recovered: boolean;
  confirmed: boolean;
  stage: boolean;
  chance: number;
};
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const validDay = (s: string) =>
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
const clean = (s: string) => norm(s.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')).replace(/\s+/g, ' ');

// A cue is the language around a literal occurrence, never the name itself.
// Avoid counting overlapping windows or repeated transcript boilerplate twice.
function context(body: string, name: string) {
  const parts = new Set<string>();
  let next = 0;
  for (let at = body.indexOf(name); at >= 0; at = body.indexOf(name, at + name.length)) {
    if (at < next) continue;
    const end = at + name.length;
    const raw = body.slice(Math.max(0, at - 40), end + 40);
    if (!eligibleSubject(name, raw, raw)) continue;
    const text = raw
      .replaceAll(name, ' □ ')
      .replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, '')
      .trim();
    if (text.length < 7) continue;
    parts.add(text);
    next = end + 80;
  }
  const n = parts.size;
  if (!n) return;
  const items = [...parts];
  const snippet = [...new Set([0, Math.floor(n / 2), n - 1])].map((i) => items[i]).join('\n');
  return { snippet, n };
}
type Encode = (fragments: string[]) => Promise<number[][][]>;
function dot(a: number[], b: number[]) {
  if (!a.length || a.length !== b.length) return -Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

export type ContextVote = { name: string; mentions: number; vector: number[]; item: Identity };
type Inspect = (meeting: string, first: boolean, candidates: ContextVote[]) => void;

export async function maskedSubjects(input: MaskInput, encode: Encode, inspect?: Inspect) {
  return collect(input, encode, inspect);
}

// Candidate availability precedes semantic ranking. No model is needed for this diagnostic.
export async function availableSubjects(input: MaskInput, inspect: Inspect) {
  await collect(input, undefined, inspect);
}

async function collect(input: MaskInput, encode?: Encode, inspect?: Inspect) {
  const { workspace, deny } = input;
  if (!workspace) throw Error('workspace required');
  const docs = input.docs
    .filter((d) => d.workspace === workspace)
    .map((d) => ({ ...d, text: clean(d.text) }));
  const byId = new Map(docs.map((d) => [d.id, d]));
  if (docs.length !== byId.size) throw Error('duplicate meeting');
  const families = meetingFamilies(
    docs,
    new Map(docs.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const catalog = input.catalog.filter((s) => s.workspace === workspace);
  const locators = new Map<string, ReturnType<typeof sourceLocator>>();
  const raw = new Map(input.docs.filter((d) => d.workspace === workspace).map((d) => [d.id, d.text]));
  const facts = input.facts.flatMap((f) => {
    const doc = byId.get(f.meetingId);
    if (
      !doc ||
      f.workspaceId !== workspace ||
      !f.id ||
      !f.entity ||
      !f.name ||
      !f.quote ||
      !f.createdAt ||
      !doc.when ||
      f.createdAt < doc.when
    )
      return [];
    if (
      !['company', 'organization', 'project'].includes(f.entityType) ||
      !eligibleSubject(f.name, norm(f.quote), f.quote)
    )
      return [];
    if (!locators.has(doc.id)) locators.set(doc.id, sourceLocator(raw.get(doc.id)!));
    if (!locators.get(doc.id)!(f.quote, f.turns)) return [];
    return [
      {
        doc,
        f,
        name: norm(f.name),
        kind: f.entityType === 'project' ? ('project' as const) : ('client' as const),
      },
    ];
  });
  const words = new Set(
    [...catalog.map((s) => norm(s.name)), ...facts.map((r) => r.name)].filter((n) => eligibleSubject(n, n)),
  );
  // Encoding is independent per fragment. Visibility, availability of names and
  // all reference pools are computed afresh for each target before scoring.
  const contexts = docs.flatMap((d) =>
    [...words].flatMap((name) => {
      const sample = context(d.text, name);
      return sample ? [{ ...sample, name, d, family: families.get(d.id)! }] : [];
    }),
  );
  const texts = encode ? [...new Set(contexts.map((s) => s.snippet))] : [];
  const vectors = new Map<string, number[]>();
  for (let start = 0; encode && start < texts.length; start += 256) {
    const batch = texts.slice(start, start + 256);
    const vs = await encode(batch);
    if (vs.length !== batch.length) throw Error('invalid vector count');
    vs.forEach((v, i) => {
      if (v[0]?.length && v[0].every(Number.isFinite)) vectors.set(batch[i], v[0]);
    });
  }
  const samples = contexts.flatMap((s) => {
    const vector = encode ? vectors.get(s.snippet) : [];
    return vector ? [{ ...s, vector }] : [];
  });
  const reserved = input.reservations.map((r) => ({ ...r, name: norm(r.name) }));
  type Match = { meeting: string; scope: string; two: boolean; contrast: boolean; manual: boolean };
  type Baseline = { meeting: string; scope: string; share: number };
  const prior: { first: Baseline[]; back: Baseline[] } = { first: [], back: [] };
  const matches: { first: Match[]; back: Match[] } = { first: [], back: [] };
  const feedback = new Map<string, NonNullable<MaskInput['feedback']>>();
  for (const f of input.feedback ?? []) {
    if (f.workspace !== workspace || !byId.has(f.meetingId) || deny.has(f.meetingId + ':' + f.scopeId))
      continue;
    feedback.set(f.meetingId, [...(feedback.get(f.meetingId) ?? []), f]);
  }
  function query(q: Doc, first: boolean): Trial | undefined {
    const cutoff = input.runs.get(q.id);
    const analyzed = !!(q.when && cutoff && cutoff >= q.when);
    if (first && (!q.when || (!input.receipts.has(q.id) && !analyzed))) return;
    const earlier = (d: Doc) =>
      families.get(q.id) !== families.get(d.id) &&
      (!first || !!(d.when && d.when < q.when && validDay(d.day) && validDay(q.day) && d.day < q.day));
    const seen = catalog.filter((s) => !first || (s.createdAt && s.createdAt < q.when));
    const proof = facts.filter((r) =>
      r.doc.id === q.id
        ? !first || (analyzed && r.f.createdAt <= cutoff!)
        : earlier(r.doc) && (!first || r.f.createdAt < q.when),
    );
    const known = new Set([...seen.map((s) => norm(s.name)), ...proof.map((r) => r.name)]);
    const longer = new Map([...known].map((n) => [n, [...known].filter((k) => k !== n && k.includes(n))]));
    const choices = new Map<string, Identity>();
    for (const name of known) {
      const matches = seen.filter((s) => norm(s.name) === name);
      const s = matches[0];
      if (
        matches.length > 1 ||
        (s && s.status !== 'active') ||
        reserved.some((r) => r.name === name && (!s || s.id !== r.owner))
      )
        continue;
      const rows = proof.filter((r) => r.name === name);
      if (new Set(rows.map((r) => r.f.entity)).size > 1 || new Set(rows.map((r) => r.kind)).size > 1)
        continue;
      if (s && rows.some((r) => r.kind !== s.kind || (s.entityId && r.f.entity !== s.entityId))) continue;
      if (
        !s &&
        !rows.some((a) =>
          rows.some(
            (b) =>
              families.get(a.doc.id) !== families.get(b.doc.id) &&
              a.f.id !== b.f.id &&
              norm(a.f.quote) !== norm(b.f.quote),
          ),
        )
      )
        continue;
      if (!s && seen.some((x) => norm(x.name).includes(name) || name.includes(norm(x.name)))) continue;
      choices.set(name, {
        name: s?.name ?? rows[0].f.name,
        scope: s?.id,
        kind: s?.kind ?? rows[0].kind,
        stage: !!rows.length,
      });
    }
    // A known longer expression can contain a short name without mentioning it.
    const accepted = (s: (typeof samples)[number]) =>
      choices.has(s.name) && !longer.get(s.name)?.some((other) => s.d.text.includes(other));
    const current = samples.filter((s) => s.d.id === q.id && accepted(s)).sort((a, b) => b.n - a.n);
    if (inspect) {
      inspect(
        q.id,
        first,
        current.map((s) => ({ name: s.name, mentions: s.n, vector: s.vector, item: choices.get(s.name)! })),
      );
      return;
    }
    // Separate supervised control. Only use other families that mentioned this
    // exact name. A label for another scope is a comparison, not a hard rejection.
    const prevalence: Baseline[] = [];
    const rated = current
      .flatMap((target) => {
        const { kind, scope } = choices.get(target.name)!;
        if (!scope || deny.has(q.id + ':' + scope)) return [];
        const votes = new Map<string, { positive: boolean; manual: boolean; sim: number; snippet: string }>();
        const conflicts = new Set<string>();
        for (const s of samples) {
          if (
            s.name !== target.name ||
            s.snippet === target.snippet ||
            !earlier(s.d) ||
            !accepted(s) ||
            deny.has(s.d.id + ':' + scope)
          )
            continue;
          const labels = (feedback.get(s.d.id) ?? []).filter(
            (f) =>
              f.kind === kind &&
              seen.some((k) => k.id === f.scopeId && k.kind === kind && k.status === 'active') &&
              (!first || (f.boundAt && f.boundAt < q.when && f.boundAt >= s.d.when)),
          );
          if (!labels.length) continue;
          const positive = labels.some((f) => f.scopeId === scope);
          const manual = labels.some((f) => f.scopeId === scope && f.confirmed);
          const sim = dot(target.vector, s.vector);
          if (!Number.isFinite(sim)) continue;
          const old = votes.get(s.family);
          if (old && old.positive !== positive) conflicts.add(s.family);
          if (!old || sim > old.sim) votes.set(s.family, { positive, manual, sim, snippet: s.snippet });
        }
        for (const family of conflicts) votes.delete(family);
        const examples = [...votes.values()];
        const rivals = examples.filter((v) => !v.positive);
        if (examples.length > rivals.length)
          prevalence.push({ meeting: q.id, scope, share: 1 - rivals.length / examples.length });
        const cutoff = Math.max(0, ...rivals.map((x) => x.sim));
        const wins = examples.filter((v) => v.positive && v.sim > cutoff + 1e-7);
        if (!wins.length) return [];
        const sim = Math.max(...wins.map((v) => v.sim));
        return [
          {
            meeting: q.id,
            scope,
            sim,
            two: new Set(wins.map((x) => x.snippet)).size >= 2,
            contrast: !!rivals.length,
            manual: wins.some((x) => x.manual && x.sim === sim),
          },
        ];
      })
      .sort((a, b) => b.sim - a.sim);
    prevalence.sort((a, b) => b.share - a.share);
    if (prevalence.length && (!prevalence[1] || prevalence[0].share > prevalence[1].share))
      prior[first ? 'first' : 'back'].push(prevalence[0]);
    if (rated.length && (!rated[1] || rated[0].sim > rated[1].sim + 1e-7))
      matches[first ? 'first' : 'back'].push(rated[0]);
    const top = current[0];
    if (!top || current[1]?.n === top.n) return;
    const item = choices.get(top.name)!;
    if (item.scope && deny.has(q.id + ':' + item.scope)) return;
    const literal = item.scope
      ? { meeting: q.id, scope: item.scope }
      : { meeting: q.id, name: item.name, kind: item.kind };
    // Compete against every eligible identity, including those absent from the
    // query meeting. A single-family match cannot count as two confirmations.
    const peers = samples.flatMap((s) => {
      if (!earlier(s.d) || !accepted(s) || s.snippet === top.snippet) return [];
      const scope = choices.get(s.name)?.scope;
      if (scope && deny.has(s.d.id + ':' + scope)) return [];
      const sim = dot(top.vector, s.vector);
      return Number.isFinite(sim) ? [{ s, sim }] : [];
    });
    const alternatives = new Set(peers.map((p) => p.s.name)).size;
    const rival = Math.max(-Infinity, ...peers.filter((p) => p.s.name !== top.name).map((p) => p.sim));
    const winners = peers.filter((p) => p.s.name === top.name && p.sim > Math.max(0, rival) + 1e-7);
    const recovered = alternatives >= 2 && winners.length > 0;
    const confirmed =
      recovered &&
      winners.some((a) => winners.some((b) => a.s.family !== b.s.family && a.s.snippet !== b.s.snippet));
    const chance = alternatives >= 2 ? peers.filter((p) => p.s.name === top.name).length / peers.length : 0;
    return {
      meeting: q.id,
      literal,
      alternatives,
      stage: item.stage,
      mentions: top.n,
      recovered,
      confirmed,
      chance,
    };
  }
  const run = (first: boolean) => docs.flatMap((q) => query(q, first) ?? []);
  return { first: run(true), back: run(false), matches, prior };
}
