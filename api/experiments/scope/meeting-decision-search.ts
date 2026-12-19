import { sourceLocator } from '../../src/modules/meeting-notes/scope/actionSources.js';
import { meetingFamilies } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { uncitedSpeech, type studyIntent } from './meeting-intent.js';

type Input = Omit<Parameters<typeof studyIntent>[0], 'agenda' | 'corrections'>;
type Encode = Parameters<typeof studyIntent>[1];
type Doc = Input['docs'][number];
type Span = { turn: number; text: string; features: Uint32Array };
type Decision = { turn: number; quote: string; text: string };
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const size = 1 << 20;

// Unit vectors of distinct character pairs. No summary, anchor or directory enters the index.
function windows(d: Doc, input: Input) {
  const { turns, parts, blocked, cited } = uncitedSpeech(d, input);
  const spans: Span[] = [];
  for (const [i, t] of turns.entries()) {
    if (blocked.has(t.n)) continue;
    const chars = Array.from(parts[i]);
    for (let start = 0; start + 6 <= chars.length; start += 120) {
      const body = chars.slice(start, start + 180);
      const keys = new Set<number>();
      for (let j = 1; j < body.length; j++)
        keys.add((body[j - 1].codePointAt(0)! * 65599 + body[j].codePointAt(0)!) & (size - 1));
      spans.push({ turn: t.n, text: body.join(''), features: Uint32Array.from(keys) });
      if (start + 180 >= chars.length) break;
    }
  }
  return { spans, cited, blocked };
}

function labels(d: Doc, input: Input, { cited, blocked }: ReturnType<typeof windows>): Decision[] {
  const locate = sourceLocator(d.text);
  const anchors = input.anchors.filter((a) => a.workspace === d.workspace && a.meeting === d.id);
  return d.nodes
    .flatMap((n) => {
      if (
        n.kind !== 'mn.decision' ||
        !n.originalAction ||
        !n.key ||
        cited.has(n.key) ||
        !n.sourceText?.trim() ||
        !n.quote
      )
        return [];
      const points = anchors.filter((a) => a.key === n.key).flatMap((a) => a.turns);
      const proof = locate(n.quote, points);
      if (!proof || blocked.has(proof.turn)) return [];
      return [{ turn: proof.turn, quote: norm(n.quote), text: norm(n.sourceText) }];
    })
    .sort((a, b) => a.turn - b.turn);
}
const match = (s: Span, g: Decision) => g.turn === s.turn && s.text.includes(g.quote);
type Weight = Map<number, number>;
// Each family supplies one contrast between decision excerpts and other speech.
// Unannotated turns may contain real decisions, so these are weak controls.
function contribution(spans: Span[], gold: Decision[]) {
  const pos = spans.filter((s) => gold.some((g) => match(s, g)));
  const other = spans.filter((s) => !gold.some((g) => s.turn === g.turn));
  if (!pos.length || !other.length) return;
  const weights: Weight = new Map();
  const add = (xs: Span[], sign: number) => {
    for (const s of xs) {
      const v = sign / (xs.length * Math.sqrt(s.features.length));
      for (const i of s.features) weights.set(i, (weights.get(i) ?? 0) + v);
    }
  };
  add(pos, 1);
  add(other, -1);
  return weights;
}

function extract(input: Input) {
  const docs = input.docs
    .filter((d) => d.workspace === input.workspace && d.when && d.text.trim())
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  const families = meetingFamilies(
    docs,
    new Map(docs.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const examples = new Map<string, { when: string; weights: Weight }>();
  const rows = docs.map((d) => {
    const evidence = windows(d, input),
      family = families.get(d.id)!;
    const gold = labels(d, input, evidence);
    if (!examples.has(family)) {
      const weights = contribution(evidence.spans, gold);
      if (weights) examples.set(family, { when: d.when, weights });
    }
    return { d, family, spans: evidence.spans, gold };
  });
  const teachers = Array.from(examples.entries());
  function predict(first: boolean) {
    const w = new Float64Array(size);
    let count = 0;
    return rows.map(({ d, family, spans, gold }) => {
      while (count < teachers.length && (!first || teachers[count][1].when < d.when)) {
        for (const [i, v] of teachers[count++][1].weights) w[i] += v;
      }
      const own = examples.get(family);
      const held = own && (!first || own.when < d.when) ? own.weights : undefined;
      // Subtraction removes the entire family, including earlier editions.
      if (count <= Number(!!held) || !spans.length) return { d, gold };
      const ordered = spans
        .map((s) => {
          let score = 0;
          for (const i of s.features) score += w[i] - (held?.get(i) ?? 0);
          return { s, score: score / Math.sqrt(s.features.length) };
        })
        .sort((a, b) => b.score - a.score);
      if (ordered[0].score <= 1e-9 || ordered[0].score - (ordered[1]?.score ?? 0) <= 1e-9) return { d, gold };
      const longest = spans.reduce((a, b) => (a.text.length >= b.text.length ? a : b));
      const best = ordered[0].s;
      const covers = (s: Span) => gold.some((g) => match(s, g));
      return {
        d,
        gold,
        choice: {
          best,
          longest,
          found: covers(best),
          longestFound: covers(longest),
          random: spans.filter(covers).length / spans.length,
          top3: ordered.slice(0, 3).some((t) => covers(t.s)),
        },
      };
    });
  }
  return {
    families: new Set(families.values()).size,
    teachers: teachers.length,
    first: predict(true),
    back: predict(false),
  };
}
type Rows = ReturnType<typeof extract>['first'];
const counter = () => ({ hit: 0, conflict: 0, unknown: 0 });
const counts = () => ({ retrieved: counter(), longest: counter(), known: counter() });
export async function replayDecisionSearch(input: Input, encode: Encode) {
  if (!input.workspace) throw Error('workspace required');
  const frozen = extract(input);
  const catalog = input.catalog.filter(
    (s) => s.workspace === input.workspace && s.status === 'active' && s.kind === 'project' && s.name.trim(),
  );
  const texts = new Set(catalog.map((s) => s.name));
  const known = (gs: Decision[]) =>
    Array.from(gs.map((g) => g.text).join('。'))
      .slice(0, 230)
      .join('');
  for (const { choice, gold } of [...frozen.first, ...frozen.back]) {
    if (!choice) continue;
    texts.add(choice.best.text);
    texts.add(choice.longest.text);
    if (gold.length) texts.add(known(gold));
    if (choice.found) for (const g of gold) texts.add(g.text);
  }
  const encoded = texts.size ? await encode([...texts]) : [];
  if (encoded.length !== texts.size) throw Error('decision vector count mismatch');
  const vectors = new Map([...texts].map((t, i) => [t, encoded[i][0]]));
  function score(a: string, b: string) {
    const x = vectors.get(a),
      y = vectors.get(b);
    if (!x?.length || !y?.length) return NaN;
    if (x.length !== y.length) throw Error('decision vector dimension mismatch');
    return x.reduce((s, n, i) => s + n * y[i], 0);
  }
  function evaluate(rows: Rows, first: boolean) {
    const covered = first ? input.covered.first : input.covered.back;
    const visible = input.docs.filter((d) => d.workspace === input.workspace);
    const out = {
      total: visible.length,
      unusable: visible.length - rows.length,
      baseline: visible.filter((d) => covered.has(d.id)).length,
      unavailable: { retrieved: 0, longest: 0, known: 0, verified: 0 },
      gold: 0,
      picked: 0,
      withoutGold: 0,
      found: 0,
      top3: 0,
      longestFound: 0,
      randomExpected: 0,
      distinct: 0,
      identified: 0,
      project: counts(),
      paired: counts(),
      missing: counter(),
      verified: counter(),
    };
    for (const { d, gold, choice } of rows) {
      if (gold.length) out.gold++;
      if (!choice) continue;
      out.picked++;
      out.withoutGold += Number(!gold.length);
      out.found += Number(choice.found);
      out.longestFound += Number(choice.longestFound);
      out.top3 += Number(choice.top3);
      out.randomExpected += choice.random;
      let identified = false;
      if (choice.found) {
        const positive = gold.filter((g) => match(choice.best, g));
        const negative = gold.filter((g) => g.turn !== choice.best.turn);
        if (negative.length) {
          out.distinct++;
          const best = (xs: Decision[]) => Math.max(...xs.map((g) => score(choice.best.text, g.text)));
          identified = best(positive) > Math.max(0, best(negative)) + 1e-9;
          out.identified += Number(identified);
        }
      }
      if (covered.has(d.id)) continue;
      const blocked = (id: string) => input.deny.has(d.id + ':' + id);
      const labels = input.refs.filter(
        (r) =>
          r.kind === 'project' &&
          r.meetingId === d.id &&
          !blocked(r.scopeId) &&
          catalog.some((s) => s.id === r.scopeId),
      );
      const pool = catalog.filter((s) => !first || (s.createdAt && s.createdAt < d.when));
      if (pool.length < 2) continue;
      const unavailable = labels.length > 0 && !labels.some((r) => pool.some((s) => s.id === r.scopeId));
      const compare = (text: string, key: keyof typeof out.project) => {
        const order = pool
          .map((s) => ({ id: s.id, value: score(s.name, text) }))
          .filter((p) => Number.isFinite(p.value))
          .sort((a, b) => b.value - a.value);
        if (
          order.length < 2 ||
          order[0].value <= 1e-9 ||
          order[0].value - order[1].value <= 1e-9 ||
          blocked(order[0].id)
        )
          return;
        const result = !labels.length
          ? 'unknown'
          : labels.some((t) => t.scopeId === order[0].id)
            ? 'hit'
            : 'conflict';
        out.project[key][result]++;
        if (unavailable) out.unavailable[key]++;
        if (gold.length) out.paired[key][result]++;
        if (key === 'retrieved') {
          if (!gold.length) out.missing[result]++;
          if (identified) {
            out.verified[result]++;
            if (unavailable) out.unavailable.verified++;
          }
        }
      };
      compare(choice.best.text, 'retrieved');
      compare(choice.longest.text, 'longest');
      if (gold.length) compare(known(gold), 'known');
    }
    return out;
  }
  return {
    families: frozen.families,
    teachers: frozen.teachers,
    first: evaluate(frozen.first, true),
    back: evaluate(frozen.back, false),
  };
}
