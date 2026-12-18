import { matchesAction } from '../../src/modules/meeting-notes/runs/staged/actionVersion.js';
import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import {
  activityLocator,
  visibleActivityTurns,
} from '../../src/modules/meeting-notes/scope/activityTurns.js';
import type { readSeriesActivity } from '../../src/modules/meeting-notes/scope/organizationSeries.js';
import { veto } from '../../src/modules/meeting-notes/scope/projectProof.js';
import type { Sample } from './meeting-witness-transfer.js';
import { feedbackFreeReport } from './meeting-feedback-free.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

export type Study = Omit<Sample, 'facts' | 'endpoints' | 'runs'> & {
  runs: (Sample['runs'][number] & { actionVersions?: unknown })[];
  actions: Awaited<ReturnType<typeof readSeriesActivity>>;
};
type Feedback = Pick<Parameters<typeof freezeStack>[0], 'refs' | 'deny'>;
type Pair = { source: string; available: string; example: string; control: string };
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const family = (d: Study['docs'][number]) => d.family || d.id;

// Pick the nearest unanchored turn that can supply the same number of
// characters. Never choose a control by its similarity to the target.
function uniqueRuns(x: Study, first: boolean) {
  const runs = new Map<string, Study['runs'][number] | null>();
  for (const r of x.runs)
    if (r.workspace === x.workspace && (first ? r.first : r.last))
      runs.set(r.meeting, runs.has(r.meeting) ? null : r);
  return runs;
}

export function pairSpeech(x: Study, first: boolean) {
  const result: Pair[] = [];
  const runs = uniqueRuns(x, first);
  for (const d of x.docs) {
    const r = runs.get(d.id);
    if (
      !x.workspace ||
      d.workspace !== x.workspace ||
      !d.text ||
      !d.when ||
      !r?.runId ||
      !r.at ||
      r.at < d.when
    )
      continue;
    const actions = x.actions.filter(
      (a) =>
        a.meeting === d.id &&
        a.workspace === x.workspace &&
        a.key &&
        a.statement?.trim() &&
        a.quote?.trim() &&
        Array.isArray(a.turns) &&
        a.created &&
        a.created >= d.when &&
        a.created <= r.at &&
        (r.actionVersions == null
          ? a.changed && a.changed >= a.created && a.changed <= r.at
          : matchesAction(r, a)),
    );
    if (!actions.length) continue;
    const reserved = new Set(actions.flatMap((a) => a.turns));
    const quotes = new Set(actions.map((a) => norm(a.quote)));
    const others = visibleActivityTurns(d.text, buildStage0({ content: d.text }).turns)
      .filter((t) => !reserved.has(t.n) && !veto.test(t.text))
      .map((t) => ({ n: t.n, text: norm(t.text) }))
      .filter((t) => ![...quotes].some((q) => t.text.includes(q)));
    const locate = activityLocator(d.text),
      seen = new Set<string>();
    for (const a of actions) {
      const hit = locate(a.quote, a.turns),
        example = norm(a.quote);
      if (!hit || veto.test(hit.context) || seen.has(example)) continue;
      const control = others
        .filter((t) => t.text.length >= example.length)
        .sort((a, b) => Math.abs(a.n - hit.turn) - Math.abs(b.n - hit.turn) || a.n - b.n)[0]
        ?.text.slice(0, example.length);
      if (!control || /[\uD800-\uDBFF]$/.test(control)) continue;
      result.push({ source: d.id, available: r.at, example, control });
      seen.add(example);
    }
  }
  return result;
}

function terms(s: string) {
  const out = new Set<string>();
  for (const w of s.match(/[\p{L}\p{N}]+/gu) ?? [])
    for (let i = 1; i < w.length; i++) {
      const k = w.slice(i - 1, i + 1);
      if (/\p{L}/u.test(k)) out.add(k);
    }
  return out;
}
type Match = { source: string; action: number; control: number };
type Trial = { pairs: number; sources: number; queries: Map<string, Match[]> };
// Index both arms identically. A target window cannot collect hits from
// unrelated parts of a long meeting. No corpus statistics or labels are fitted.
function retrieve(x: Study, first: boolean): Trial {
  const docs = new Map(x.docs.filter((d) => d.workspace === x.workspace).map((d) => [d.id, d]));
  const pairs = pairSpeech(x, first);
  const index = new Map<string, number[]>(),
    lengths: number[] = [];
  for (const p of pairs)
    for (const text of [p.example, p.control]) {
      const keys = terms(text),
        id = lengths.push(keys.size) - 1;
      for (const k of keys) {
        if (!index.has(k)) index.set(k, []);
        index.get(k)!.push(id);
      }
    }
  const runs = uniqueRuns(x, first);
  const queries = new Map<string, Match[]>();
  for (const d of docs.values()) {
    if (!d.text || (first && (!d.when || !x.triggers.has(d.id)))) continue;
    // Only the source analysis may finish later. Imports, bindings and the
    // directory must already exist at target ingestion in both first-pass arms.
    const completed = runs.get(d.id);
    const cutoff = completed?.runId && completed.at > d.when ? completed.at : d.when;
    const available = pairs.map((p) => {
      const source = docs.get(p.source)!;
      return family(source) !== family(d) && (!first || (source.when < d.when && p.available < cutoff));
    });
    const max = new Float64Array(lengths.length),
      counts = new Uint32Array(lengths.length);
    for (const raw of d.text.replace(/<!--[\s\S]*?(?:-->|$)/g, '。').split(/[。！？!?；;\n]/)) {
      const s = norm(raw);
      if (s.length < 5 || veto.test(s)) continue;
      for (let start = 0; start < s.length; start += 50) {
        const window = s.slice(start, start + 100),
          touched: number[] = [];
        for (const k of terms(window))
          for (const i of index.get(k) ?? []) if (available[i >> 1] && counts[i]++ === 0) touched.push(i);
        for (const i of touched) {
          const n = counts[i];
          counts[i] = 0;
          if (n < 4) continue;
          const p = pairs[i >> 1];
          if (
            s.includes(p.example) ||
            s.includes(p.control) ||
            p.example.includes(s) ||
            p.control.includes(s)
          )
            continue;
          max[i] = Math.max(max[i], n / Math.sqrt(lengths[i]));
        }
        if (start + 100 >= s.length) break;
      }
    }
    const bySource = new Map<string, Match>();
    for (const [i, p] of pairs.entries()) {
      if (!max[i * 2] && !max[i * 2 + 1]) continue;
      const m = bySource.get(p.source) ?? { source: p.source, action: 0, control: 0 };
      m.action = Math.max(m.action, max[i * 2]);
      m.control = Math.max(m.control, max[i * 2 + 1]);
      bySource.set(p.source, m);
    }
    queries.set(d.id, [...bySource.values()]);
  }
  return { pairs: pairs.length, sources: new Set(pairs.map((p) => p.source)).size, queries };
}

type Mode = 'action' | 'control' | 'difference' | 'repeated';
type Vote = { scope: string; group: string; action: number; control: number };
function choose(votes: Vote[], mode: Mode) {
  const rank =
    mode === 'action' || mode === 'control' ? (v: Vote) => v[mode] : (v: Vote) => v.action - v.control;
  const top = votes.filter((v) => rank(v) > 0).sort((a, b) => rank(b) - rank(a));
  const leader = top[0];
  if (!leader) return;
  const next = mode === 'repeated' ? top.find((v) => v.group !== leader.group) : leader;
  if (!next || top.some((v) => rank(v) >= rank(next) && v.scope !== leader.scope)) return;
  return leader.scope;
}

export async function actionControl(x: Study, load: () => Promise<Feedback>) {
  if (!x.workspace) throw Error('workspace required');
  const early = retrieve(x, true),
    late = retrieve(x, false);
  const runs = uniqueRuns(x, true);
  const arrival: Trial = { ...early, queries: new Map() };
  for (const d of x.docs) {
    if (d.workspace !== x.workspace) continue;
    const matches = early.queries.get(d.id);
    if (matches)
      arrival.queries.set(
        d.id,
        matches.filter((m) => runs.get(m.source)!.at < d.when),
      );
  }
  const feedback = await load();
  const common = { workspace: x.workspace, docs: x.docs, catalog: x.catalog };
  const empty = { ...common, roots: new Set<string>(), refs: [], deny: new Set<string>() };
  const { refs, active } = freezeStack({ ...empty, ...feedback }, [], false);
  const docs = new Map(x.docs.filter((d) => d.workspace === x.workspace).map((d) => [d.id, d]));
  const baseline = await feedbackFreeReport({ ...common, base: x.base }, async () => feedback);
  async function evaluate(t: Trial, pass: 'first' | 'back') {
    const first = pass === 'first';
    const frozen = freezeStack(empty, [{ name: 'base', rows: x.base[pass] }], first);
    const picks: Record<Mode, Map<string, string>> = {
      action: new Map(),
      control: new Map(),
      difference: new Map(),
      repeated: new Map(),
    };
    let matched = 0,
      withHistory = 0;
    for (const [meeting, matches] of t.queries) {
      if (frozen.kept.has(meeting) || !matches.length) continue;
      matched++;
      const q = docs.get(meeting)!;
      const direct = new Set<string>();
      const labels = new Map<string, Set<string>>();
      for (const r of refs) {
        const d = docs.get(r.meetingId),
          created = active.get(r.scopeId)?.createdAt;
        if (r.kind !== 'project' || !d || family(d) === family(q)) continue;
        if (
          first &&
          (!created ||
            created >= q.when ||
            !d.when ||
            d.when >= q.when ||
            !r.boundAt ||
            r.boundAt < d.when ||
            r.boundAt >= q.when)
        )
          continue;
        direct.add(d.id);
        if (!labels.has(family(d))) labels.set(family(d), new Set());
        labels.get(family(d))!.add(r.scopeId);
      }
      const votes: Vote[] = [];
      for (const m of matches) {
        const group = family(docs.get(m.source)!),
          known = labels.get(group);
        if (direct.has(m.source) && known?.size === 1) votes.push({ ...m, scope: [...known][0], group });
      }
      if (votes.length) withHistory++;
      for (const mode of Object.keys(picks) as Mode[]) {
        const choice = choose(votes, mode);
        if (choice) picks[mode].set(meeting, choice);
      }
    }
    async function branch(choices: Map<string, string>) {
      const rows: Proposal[] = [...choices].map(([meeting, scope]) => ({ meeting, scope }));
      const base = first ? { first: rows, back: [] } : { first: [], back: rows };
      const r = (await feedbackFreeReport({ ...common, base }, async () => feedback))[pass];
      return {
        gain: r.afterVeto,
        veto: r.rejected.project,
        total: r.afterVeto.covered + baseline[pass].afterVeto.covered,
      };
    }
    const overlap = { same: 0, actionOnlyHit: 0, controlOnlyHit: 0, both: 0, neither: 0, unknown: 0 };
    for (const [meeting, a] of picks.action) {
      const b = picks.control.get(meeting);
      if (!b || feedback.deny.has(meeting + ':' + a) || feedback.deny.has(meeting + ':' + b)) continue;
      if (a === b) {
        overlap.same++;
        continue;
      }
      const expected = refs
        .filter((r) => r.meetingId === meeting && r.kind === 'project')
        .map((r) => r.scopeId);
      if (!expected.length) overlap.unknown++;
      else if (expected.includes(a) && !expected.includes(b)) overlap.actionOnlyHit++;
      else if (expected.includes(b) && !expected.includes(a)) overlap.controlOnlyHit++;
      else if (expected.includes(a)) overlap.both++;
      else overlap.neither++;
    }
    return {
      total: docs.size,
      pairs: t.pairs,
      sources: t.sources,
      matched,
      withHistory,
      baseline: baseline[pass].afterVeto,
      overlap,
      action: await branch(picks.action),
      control: await branch(picks.control),
      difference: await branch(picks.difference),
      repeated: await branch(picks.repeated),
      confirmedMisbindings: null,
    };
  }
  return {
    first: await evaluate(arrival, 'first'),
    byCompletion: await evaluate(early, 'first'),
    back: await evaluate(late, 'back'),
  };
}
