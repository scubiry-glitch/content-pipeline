import type { StageRelation } from '../../../src/modules/content-library/index.js';
import { sourceLocator } from '../../../src/modules/meeting-notes/scope/actionSources.js';
import { meetingFamilies } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import type { MaskInput } from './maskedSubjects.js';
import type { Statement } from './stageParticipation.js';

export type RoleTrial = Pick<MaskInput, 'docs' | 'catalog' | 'deny' | 'workspace' | 'runs'> & {
  facts: StageRelation[];
  actions: Statement[];
  refs: { meetingId: string; scopeId: string; kind: string; boundAt?: string }[];
};
type Encoder = (xs: string[]) => Promise<number[][][]>;
type Frame = { who: string; work: string; quote: string; at: string; action?: string };
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const day = (s: string) => Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
function frames(input: RoleTrial, doc: RoleTrial['docs'][number]) {
  const locate = sourceLocator(doc.text);
  const actions = new Map<number, string>();
  for (const a of input.actions) {
    if (
      a.workspace !== doc.workspace ||
      a.meeting !== doc.id ||
      !a.key ||
      !a.quote ||
      !a.at ||
      a.at < doc.when ||
      (a.kind !== 'commitment' && a.kind !== 'decision')
    )
      continue;
    const hit = locate(a.quote, a.turns);
    if (hit && (!actions.has(hit.turn) || actions.get(hit.turn)! > a.at)) actions.set(hit.turn, a.at);
  }
  const out: Frame[] = [];
  for (const f of input.facts) {
    if (
      f.workspaceId !== doc.workspace ||
      f.meetingId !== doc.id ||
      !f.id ||
      !f.createdAt ||
      !doc.when ||
      f.createdAt < doc.when ||
      !f.subject?.trim() ||
      !f.predicate?.trim() ||
      !f.object?.trim() ||
      !f.quote?.trim()
    )
      continue;
    const hit = locate(f.quote, f.turns);
    if (!hit) continue;
    const who = norm(f.subject);
    const work = norm(f.predicate + ' ' + f.object).replaceAll(who, '□');
    out.push({ who, work, quote: norm(f.quote), at: f.createdAt, action: actions.get(hit.turn) });
  }
  return out;
}
async function index(rows: Frame[], encode: Encoder) {
  const strings = [...new Set(rows.flatMap((x) => [x.who, x.work, x.quote]))];
  const result = new Map<string, number>();
  const vectors: Float32Array[] = [];
  for (let i = 0; i < strings.length; i += 800) {
    const batch = strings.slice(i, i + 800);
    const values = await encode(batch);
    if (values.length !== batch.length) throw Error('missing embeddings');
    values.forEach((vs, j) => {
      const v = vs[0];
      if (!v?.length || v.length !== (vectors[0]?.length ?? v.length)) throw Error('invalid dimensions');
      const length = Math.hypot(...v);
      if (!Number.isFinite(length) || !length) throw Error('invalid embeddings');
      result.set(batch[j], vectors.length);
      vectors.push(Float32Array.from(v, (x) => x / length));
    });
  }
  // Cache only used pairs, shared by both clocks and both kinds of label.
  const cache = new Map<number, Float32Array>();
  return (x: string, y: string) => {
    const i = result.get(x)!,
      j = result.get(y)!;
    if (i === j) return 1;
    const high = Math.max(i, j),
      low = Math.min(i, j);
    let row = cache.get(high);
    if (!row) {
      row = new Float32Array(high).fill(NaN);
      cache.set(high, row);
    }
    if (Number.isNaN(row[low])) {
      const a = vectors[high],
        b = vectors[low];
      let dot = 0;
      for (let k = 0; k < a.length; k++) dot += a[k] * b[k];
      row[low] = dot;
    }
    return row[low];
  };
}
const methods = ['subject', 'work', 'quote', 'unpaired', 'paired', 'rotated', 'literal', 'action'] as const;
type Method = (typeof methods)[number];
type Scores = Partial<Record<Method, number>> & { witnesses: Set<string> };
type Kind = 'project' | 'client';
type Picks = Partial<Record<Method | 'corroborated' | 'agreement' | 'crossChecked' | 'sensitive', string>>;
function compare(target: Frame[], source: Frame[], dot: Awaited<ReturnType<typeof index>>): Scores {
  const scores: Scores = { witnesses: new Set<string>() };
  const n = target.length;
  if (!n || !source.length) return scores;
  // Preserve the exact set of actors and tasks. Shift only the actors.
  const shift = target.findIndex((f) => f.who !== target[0].who);
  let literal = 0,
    act = 0;
  for (let i = 0; i < n; i++) {
    const x = target[i];
    const z = target[(i + Math.max(0, shift)) % n];
    let s = -Infinity,
      w = -Infinity,
      q = -Infinity,
      p = -Infinity,
      r = -Infinity;
    const matches: string[] = [];
    for (const y of source) {
      const a = dot(x.who, y.who),
        b = dot(x.work, y.work);
      s = Math.max(s, a);
      w = Math.max(w, b);
      q = Math.max(q, dot(x.quote, y.quote));
      const value = (a + b) / 2;
      if (value > p + 1e-7) matches.length = 0;
      if (value >= p - 1e-7) matches.push(y.quote.replace(/\s/g, ''));
      p = Math.max(p, value);
      if (shift > 0) r = Math.max(r, (dot(z.who, y.who) + b) / 2);
    }
    for (const m of matches) scores.witnesses.add(m);
    scores.subject = (scores.subject ?? 0) + s / n;
    scores.work = (scores.work ?? 0) + w / n;
    scores.quote = (scores.quote ?? 0) + q / n;
    scores.unpaired = (scores.unpaired ?? 0) + (s + w) / 2 / n;
    scores.paired = (scores.paired ?? 0) + p / n;
    if (shift > 0) scores.rotated = (scores.rotated ?? 0) + r / n;
    if (x.quote.includes(x.who)) {
      scores.literal = (scores.literal ?? 0) + p;
      literal++;
    }
    if (x.action) {
      scores.action = (scores.action ?? 0) + p;
      act++;
    }
  }
  if (literal) scores.literal! /= literal;
  if (act) scores.action! /= act;
  return scores;
}
type Peer = { family: string; labels: Record<Kind, string[]>; scores: Scores };
function choose(peers: Peer[], kind: Kind, denied: (id: string) => boolean) {
  const choices: Picks = {};
  for (const method of methods) {
    const rows = peers.flatMap((p) =>
      p.scores[method] === undefined
        ? []
        : p.labels[kind].map((id) => ({
            id,
            score: p.scores[method]!,
            family: p.family,
            witnesses: p.scores.witnesses,
          })),
    );
    rows.sort((a, b) => b.score - a.score);
    const best = rows[0],
      other = rows.find((x) => x.id !== best.id);
    if (!best || !other || best.score <= 0 || best.score - other.score <= 1e-7 || denied(best.id)) continue;
    choices[method] = best.id;
    if (
      method === 'paired' &&
      rows.some(
        (x) =>
          x.id === best.id &&
          x.family !== best.family &&
          x.score - other.score > 1e-7 &&
          ![...x.witnesses].some((q) => best.witnesses.has(q)),
      )
    )
      choices.corroborated = best.id;
  }
  if (choices.paired && choices.paired === choices.quote) choices.agreement = choices.paired;
  if (choices.agreement && choices.corroborated === choices.agreement)
    choices.crossChecked = choices.agreement;
  if (choices.paired && choices.rotated && choices.paired !== choices.rotated)
    choices.sensitive = choices.paired;
  return choices;
}
export async function factRoles(input: RoleTrial, encode: Encoder) {
  const { workspace } = input;
  if (!workspace) throw Error('missing workspace');
  const docs = input.docs.filter((d) => d.workspace === workspace);
  if (new Set(docs.map((d) => d.id)).size !== docs.length) throw Error('duplicate document');
  const family = meetingFamilies(
    docs.map((d) => ({ ...d, text: d.text.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ') })),
    new Map(docs.map((d) => [d.id, d.family ?? d.id])),
  );
  const corpus = docs.map((d) => ({ ...d, group: family.get(d.id)!, items: frames(input, d) }));
  const dot = await index(
    corpus.flatMap((d) => d.items),
    encode,
  );
  const select = (items: Frame[], cutoff?: string) => {
    const map = new Map<string, Frame>();
    for (const f of items) {
      if (cutoff && f.at > cutoff) continue;
      const k = JSON.stringify([f.who, f.work, f.quote]);
      map.set(k, { ...f, action: cutoff && f.action && f.action > cutoff ? undefined : f.action });
    }
    return [...map.values()];
  };
  function pass(first: boolean) {
    return corpus.flatMap((d) => {
      const end = input.runs.get(d.id);
      if (first && (!end || !d.when || end < d.when)) return [];
      const own = select(d.items, first ? end : undefined);
      if (!own.length) return [];
      const active = new Map(
        input.catalog
          .filter(
            (s) =>
              s.workspace === workspace &&
              s.status === 'active' &&
              (!first || (s.createdAt && s.createdAt < d.when)),
          )
          .map((s) => [s.id, s]),
      );
      const groups = new Map<string, typeof corpus>();
      for (const other of corpus) {
        if (
          other.group === d.group ||
          (first &&
            (!other.when || other.when >= d.when || !day(other.day) || !day(d.day) || other.day >= d.day))
        )
          continue;
        const g = groups.get(other.group) ?? [];
        g.push(other);
        groups.set(other.group, g);
      }
      const peers: Peer[] = [];
      const quotes = new Set(own.map((f) => f.quote.replace(/\s/g, '')));
      for (const [group, list] of groups) {
        const examples = list
          .map((doc) => {
            const items = select(
              doc.items.filter((f) => (!first || f.at < d.when) && !quotes.has(f.quote.replace(/\s/g, ''))),
            );
            const labels = input.refs.filter(
              (t) =>
                t.meetingId === doc.id &&
                active.get(t.scopeId)?.kind === t.kind &&
                !input.deny.has(doc.id + ':' + t.scopeId) &&
                (!first || (t.boundAt && t.boundAt >= doc.when && t.boundAt < d.when)),
            );
            return { doc, items, labels };
          })
          .sort((a, b) => a.doc.when.localeCompare(b.doc.when) || a.doc.id.localeCompare(b.doc.id));
        const cached = new Map<string, Scores>();
        const versions = new Set(
          examples.flatMap((e) => e.labels.filter((t) => t.kind === 'project').map((t) => t.scopeId)),
        );
        for (const kind of ['project', 'client'] as const) {
          if (kind === 'project' && versions.size !== 1) continue;
          const source = examples.find((e) => e.items.length && e.labels.some((t) => t.kind === kind));
          if (!source) continue;
          const ids = [...new Set(source.labels.filter((t) => t.kind === kind).map((t) => t.scopeId))];
          const allowed = ids.filter((id) => !list.some((v) => input.deny.has(v.id + ':' + id)));
          if (!allowed.length) continue;
          if (!cached.has(source.doc.id)) cached.set(source.doc.id, compare(own, source.items, dot));
          peers.push({
            family: group,
            labels: { project: [], client: [], [kind]: allowed },
            scores: cached.get(source.doc.id)!,
          });
        }
      }
      const pick = (k: Kind) => choose(peers, k, (id) => input.deny.has(d.id + ':' + id));
      return [
        {
          meeting: d.id,
          literal: own.filter((x) => x.quote.includes(x.who)).length,
          action: own.filter((x) => x.action).length,
          project: pick('project'),
          client: pick('client'),
        },
      ];
    });
  }
  return { first: pass(true), back: pass(false) };
}
