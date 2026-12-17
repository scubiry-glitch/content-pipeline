import type { BusinessMeeting, BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import {
  sourceLocator,
  type readActionAnchors,
} from '../../src/modules/meeting-notes/scope/actionSources.js';
import { meetingFamilies } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import type { readCorrections } from './meeting-corrections.js';

type Doc = BusinessMeeting & { workspace: string };
type Scope = BusinessScope & { workspace: string; createdAt?: string };
type Input = {
  workspace: string;
  docs: Doc[];
  catalog: Scope[];
  anchors: Awaited<ReturnType<typeof readActionAnchors>>;
  agenda: { workspace: string; meeting: string; title: string; quote: string | null; turns: number[] }[];
  edges: { workspaceId: string; meeting: string; source: string; quote: string }[];
  refs: { meetingId: string; scopeId: string; kind: string; confirmed?: boolean }[];
  deny: ReadonlySet<string>;
  covered: { first: Set<string>; back: Set<string> };
  corrections: () => ReturnType<typeof readCorrections>;
};
type Encode = (xs: string[]) => Promise<number[][][]>;
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const unique = <T>(xs: T[]) => [...new Set(xs)];
const epsilon = 1e-9;
const viewNames = ['raw', 'center', 'masked', 'speech'] as const;
type View = (typeof viewNames)[number];

export function uncitedSpeech(d: Pick<Doc, 'id' | 'text'>, input: Pick<Input, 'edges' | 'workspace'>) {
  const links = input.edges.filter((e) => e.workspaceId === input.workspace && e.meeting === d.id);
  const cited = new Set(links.map((e) => e.source));
  const quotes = links.map((e) => norm(e.quote)).filter((t) => t.length >= 6);
  const turns = buildStage0({ content: d.text }).turns;
  const blocked = new Set<number>();
  // Remove all turns touched by a citation, including duplicate occurrences.
  const parts = turns.map((t) => norm(t.text.replace(/<!--[\s\S]*?-->/g, '')));
  const body = parts.join('');
  for (const quote of quotes) {
    for (let i = body.indexOf(quote); i >= 0; i = body.indexOf(quote, i + 1)) {
      let start = 0;
      for (const [j, s] of parts.entries()) {
        if (start < i + quote.length && start + s.length > i) blocked.add(turns[j].n);
        start += s.length;
      }
    }
  }
  return { turns, parts, quotes, blocked, cited };
}

function independent(d: Doc, input: Input) {
  const { quotes, blocked, cited } = uncitedSpeech(d, input);
  const anchors = input.anchors.filter((a) => a.workspace === d.workspace && a.meeting === d.id);
  for (const a of anchors) if (cited.has(a.key)) for (const t of a.turns) blocked.add(t);
  const locate = sourceLocator(d.text);
  const collect = (text: string, quote: string | null, points: number[]) => {
    if (!quote || !text?.trim() || points.some((t) => blocked.has(t))) return [];
    const proof = locate(quote, points);
    if (!proof || quotes.some((q) => norm(quote).includes(q) || q.includes(norm(quote)))) return [];
    return [{ text, quote, at: proof.turn }];
  };
  const agenda = input.agenda
    .filter((a) => a.workspace === d.workspace && a.meeting === d.id)
    .flatMap((a) => collect(a.title, a.quote, a.turns));
  const decisions = d.nodes.flatMap((n) =>
    n.kind === 'mn.decision' && n.originalAction && n.key && n.sourceText && n.quote && !cited.has(n.key)
      ? collect(
          n.sourceText,
          n.quote,
          anchors.filter((a) => a.key === n.key).flatMap((a) => a.turns),
        )
      : [],
  );
  return { agenda, decisions, all: [...agenda, ...decisions].sort((a, b) => a.at - b.at) };
}

async function freeze(input: Input, encode: Encode) {
  const ws = input.workspace;
  if (!ws) throw Error('workspace required');
  const docs = input.docs.filter((d) => d.workspace === ws);
  const families = meetingFamilies(
    docs,
    new Map(docs.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const catalog = input.catalog.filter((s) => s.workspace === ws);
  const names = unique(
    catalog
      .flatMap((s) => [s.name, ...(s.aliases ?? [])])
      .map(norm)
      .filter((s) => s.length >= 2),
  ).sort((a, b) => b.length - a.length);
  const hide = (s: string) => names.reduce((t, w) => t.replaceAll(w, ' '), s).trim();
  const texts: string[] = [],
    index = new Map<string, number>();
  const add = (s: string) => {
    const text = Array.from(s).slice(0, 230).join('');
    if (!text) return -1;
    if (!index.has(text)) index.set(text, texts.push(text) - 1);
    return index.get(text)!;
  };
  const options = catalog
    .filter((s) => s.status === 'active' && norm(s.name).length >= 2)
    .map((s) => ({ s, i: add(s.name) }));
  const rows = docs
    .filter((d) => d.when && d.text.trim())
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id))
    .flatMap((d) => {
      const work = independent(d, input);
      if (!work.all.length) return [];
      const join = (key: 'text' | 'quote') => unique(work.all.map((x) => norm(x[key]))).join('。');
      const raw = join('text');
      return [
        {
          d,
          family: families.get(d.id)!,
          decision: !!work.decisions.length,
          agenda: !!work.agenda.length,
          views: [add(raw), add(hide(raw)), add(hide(join('quote')))],
        },
      ];
    });
  const encoded = texts.length ? await encode(texts) : [];
  if (encoded.length !== texts.length) throw Error('intent vector count mismatch');
  const vectors = encoded.map((chunks) => chunks[0]);
  const similarity = (i: number, j: number) => {
    const a = vectors[i],
      b = vectors[j];
    if (!a?.length || !b?.length) return NaN;
    if (a.length !== b.length) throw Error('intent vector dimension mismatch');
    return a.reduce((s, n, k) => s + n * b[k], 0);
  };
  const scored = rows.map((r) => ({
    ...r,
    values: r.views.map((i) => options.map((x) => similarity(i, x.i))),
  }));
  const representatives = [...new Set(scored.map((t) => t.family))].map(
    (f) => scored.find((t) => t.family === f)!,
  );
  function rank(first: boolean) {
    return scored.map((r) => {
      const history = representatives.filter((h) => h.family !== r.family && (!first || h.d.when < r.d.when));
      const pools = r.values.map((_, i) => history.filter((h) => vectors[h.views[i]]?.length));
      const choices = options.flatMap(({ s }, k) => {
        if (first && (!s.createdAt || s.createdAt >= r.d.when)) return [];
        const [center, masked, speech] = pools.map((pool, i) =>
          pool.length ? r.values[i][k] - pool.reduce((sum, h) => sum + h.values[i][k], 0) / pool.length : NaN,
        );
        return [{ s, raw: r.values[0][k], center, masked, speech }];
      });
      return { d: r.d, family: r.family, choices };
    });
  }
  return {
    total: docs.length,
    decisions: rows.filter((x) => x.decision).length,
    agendas: rows.filter((x) => x.agenda).length,
    first: rank(true),
    back: rank(false),
  };
}
type Ranked = Awaited<ReturnType<typeof freeze>>['first'][number];
function pick(r: Ranked, kind: string, key: View) {
  const choices = r.choices
    .filter((t) => t.s.kind === kind && Number.isFinite(t[key]))
    .sort((a, b) => b[key] - a[key]);
  if (choices.length < 2 || choices[0][key] <= epsilon || choices[0][key] - choices[1][key] <= epsilon)
    return;
  return choices[0].s.id;
}
const tally = () => ({ hit: 0, conflict: 0, unknown: 0, added: 0 });
function evaluate(input: Input, rows: Ranked[], covered: Set<string>) {
  const counts = () => ({ raw: tally(), center: tally(), masked: tally(), speech: tally(), strict: tally() });
  const out = {
    baseline: covered.size,
    evidence: 0,
    added: 0,
    allVerified: 0,
    anyConflict: 0,
    hasUnknown: 0,
    project: counts(),
    client: counts(),
  };
  for (const r of rows) {
    if (covered.has(r.d.id)) continue;
    out.evidence++;
    const outcomes: ('hit' | 'unknown' | 'conflict')[] = [];
    const blocked = (id: string) => input.deny.has(r.d.id + ':' + id);
    for (const kind of ['project', 'client'] as const) {
      const labels = input.refs.filter(
        (t) =>
          t.meetingId === r.d.id &&
          t.kind === kind &&
          !blocked(t.scopeId) &&
          input.catalog.some(
            (s) =>
              s.workspace === input.workspace &&
              s.kind === kind &&
              s.id === t.scopeId &&
              s.status === 'active',
          ),
      );
      const measure = (id: string | undefined, stats: ReturnType<typeof tally>) => {
        if (!id || blocked(id)) return;
        stats.added++;
        const outcome = !labels.length
          ? 'unknown'
          : labels.some((t) => t.scopeId === id)
            ? 'hit'
            : 'conflict';
        stats[outcome]++;
        return outcome;
      };
      const winners = viewNames.map((k) => pick(r, kind, k));
      viewNames.forEach((k, i) => measure(winners[i], out[kind][k]));
      if (winners[1] === winners[2] && winners[2] === winners[3]) {
        const verdict = measure(winners[1], out[kind].strict);
        if (verdict) outcomes.push(verdict);
      }
    }
    if (outcomes.length) {
      out.added++;
      if (outcomes.includes('conflict')) out.anyConflict++;
      else if (outcomes.includes('unknown')) out.hasUnknown++;
      else out.allVerified++;
    }
  }
  return out;
}

function audit(
  input: Input,
  rows: Ranked[],
  edits: Awaited<ReturnType<typeof readCorrections>>,
  kind: string,
) {
  const valid = edits.filter(
    (e) =>
      e.workspace === input.workspace &&
      e.kind === kind &&
      e.before !== e.after &&
      !input.deny.has(e.meeting + ':' + e.after) &&
      [e.before, e.after].every((id) =>
        input.catalog.some(
          (s) => s.workspace === input.workspace && s.kind === kind && s.id === id && s.status === 'active',
        ),
      ) &&
      input.docs.some((d) => d.workspace === input.workspace && d.id === e.meeting) &&
      input.refs.some((r) => r.meetingId === e.meeting && r.kind === kind && r.scopeId === e.after) &&
      !input.refs.some((r) => r.meetingId === e.meeting && r.kind === kind && r.scopeId === e.before),
  );
  const representatives = rows.filter((r, i) => rows.findIndex((p) => p.family === r.family) === i);
  const contrast = (key: View) => {
    const stats = {
      win: 0,
      loss: 0,
      tie: 0,
      missing: 0,
      top: 0,
      controlled: 0,
      actual: 0,
      expected: 0,
      alternative: 0,
      againstOther: 0,
    };
    for (const e of valid) {
      const row = rows.find((r) => r.d.id === e.meeting);
      const delta = (r: Ranked, other: string) => {
        const score = (id: string) => r.choices.find((t) => t.s.id === id)?.[key] ?? NaN;
        return score(e.after) - score(other);
      };
      if (!row || !Number.isFinite(delta(row, e.before))) {
        stats.missing++;
        continue;
      }
      const diff = delta(row, e.before);
      stats[diff > epsilon ? 'win' : diff < -epsilon ? 'loss' : 'tie']++;
      if (pick(row, kind, key) === e.after) stats.top++;
      const controls = representatives.filter(
        (r) => r.family !== row.family && Number.isFinite(delta(r, e.before)),
      );
      if (controls.length) {
        stats.controlled++;
        if (diff > epsilon) stats.actual++;
        stats.expected += controls.filter((r) => delta(r, e.before) > epsilon).length / controls.length;
      }
      const alternatives = unique(
        valid
          .filter(
            (x) =>
              x.before === e.before &&
              x.after !== e.after &&
              rows.some((r) => r.d.id === x.meeting && r.family !== row.family),
          )
          .map((x) => x.after),
      );
      if (alternatives.length) {
        stats.alternative++;
        if (alternatives.every((id) => delta(row, id) > epsilon)) stats.againstOther++;
      }
    }
    return stats;
  };
  return {
    count: valid.length,
    before: unique(valid.map((e) => e.before)).length,
    after: unique(valid.map((e) => e.after)).length,
    raw: contrast('raw'),
    center: contrast('center'),
    masked: contrast('masked'),
    speech: contrast('speech'),
  };
}
export async function studyIntent(input: Input, encode: Encode) {
  const frozen = await freeze(input, encode);
  const first = evaluate(input, frozen.first, input.covered.first),
    back = evaluate(input, frozen.back, input.covered.back);
  const edits = await input.corrections();
  const corrections = {
    project: audit(input, frozen.back, edits, 'project'),
    client: audit(input, frozen.back, edits, 'client'),
  };
  return {
    total: frozen.total,
    usable: frozen.first.length,
    decisions: frozen.decisions,
    agendas: frozen.agendas,
    first,
    back,
    corrections,
  };
}
