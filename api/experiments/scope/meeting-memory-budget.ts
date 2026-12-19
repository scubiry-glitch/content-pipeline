import { createHash } from 'node:crypto';
import { businessMemory, type LocalEncoder } from './models/businessMemory.js';
import type { LanguageInput } from '../../src/modules/meeting-notes/scope/projectLanguage.js';
import { meetingFamilies } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { recordFor } from './meeting-memory-trial.js';
import { transcriptMentions } from '../../scripts/knowledge/meeting-project-recall.js';
import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';

export type CardRequest = { 本场: string[]; 候选: Record<string, string[]> };
type Judge = (batch: CardRequest[]) => Promise<string[]>;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const arms = ['recent', 'nearest', 'profile', 'memory'] as const;
type Arm = (typeof arms)[number];
const clean = (s: string) => s.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ').trim();
const letters = 'ABC';

function unit(parts: number[][]) {
  if (!parts.length) return [];
  const v = Array<number>(parts[0].length).fill(0);
  for (const part of parts) {
    if (part.length !== v.length || !part.every(Number.isFinite)) throw Error('invalid memory vector');
    for (let j = 0; j < v.length; j++) v[j] += part[j];
  }
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return n ? v.map((x) => x / n) : [];
}
function dot(a: number[], b: number[]) {
  if (!a.length || !b.length) return 0;
  if (a.length !== b.length) throw Error('incompatible memory vector');
  let result = 0;
  for (let i = 0; i < a.length; i++) result += a[i] * b[i];
  return result;
}
function excerpts(body: string) {
  const text = Array.from(body.replace(/\s+/g, ' '));
  const span = Math.max(0, text.length - 90);
  const starts = text.length <= 270 ? [0, 90, 180] : [0, Math.floor(span / 2), span];
  return [
    ...new Set(
      starts
        .map((i) =>
          text
            .slice(i, i + 90)
            .join('')
            .trim(),
        )
        .filter(Boolean),
    ),
  ];
}
type Source = {
  id: string;
  scope: string;
  when: string;
  raw: string[];
  facts: string[];
  body: number[];
  state: number[];
};
type Pick = { scope: string; score: number; lines: string[] };
type Ranking = { cards: Pick[]; winner?: string };
function rank(groups: Map<string, Source[]>, query: number[], arm: Arm): Ranking {
  const all: Pick[] = [];
  const profile = arm === 'profile' || arm === 'memory';
  const vector = (s: Source) => (arm === 'memory' ? s.state : s.body);
  for (const [scope, items] of groups) {
    const ranked = items
      .map((s) => ({ s, sim: dot(query, vector(s)) }))
      .sort(
        (a, b) =>
          (arm === 'recent' ? b.s.when.localeCompare(a.s.when) : b.sim - a.sim) ||
          a.s.id.localeCompare(b.s.id),
      );
    const best = ranked[0];
    const score =
      arm === 'recent' ? Date.parse(best.s.when) : profile ? dot(query, unit(items.map(vector))) : best.sim;
    const sources = ranked
      .slice(0, profile ? 3 : 1)
      .map(({ s }) => (arm === 'memory' && s.facts.length ? s.facts : s.raw));
    const lines = [...new Set([0, 1, 2].flatMap((i) => sources.flatMap((s) => (s[i] ? [s[i]] : []))))].slice(
      0,
      3,
    );
    if (lines.length) all.push({ scope, score, lines });
  }
  all.sort((a, b) => b.score - a.score);
  // Equal scores across the boundary cannot choose which project the reader sees.
  const cards = all.slice(0, 3).filter((c) => !all[3] || c.score > all[3].score);
  return { cards, winner: cards.length && cards[0].score !== cards[1]?.score ? cards[0].scope : undefined };
}
type Trial = {
  meeting: string;
  possible: Set<string>;
  facts: boolean;
  current: string[];
  ranks: Record<Arm, Ranking>;
  answers: Partial<Record<Arm, { choice?: string; invalid: boolean }>>;
};
const counts = () => ({ hit: 0, conflict: 0, unknown: 0, abstain: 0, invalid: 0 });
const emptyGaps = () => ({
  unavailableCatalog: 0,
  noEarlierSource: 0,
  noBinding: 0,
  filtered: 0,
  reachable: 0,
});
type Gap = keyof ReturnType<typeof emptyGaps>;
// Attribute losses only after both passes and all reader responses have frozen.
// A retrospectively matching source is not itself evidence available at arrival.
function evidenceGap(
  row: Trial,
  truth: string,
  frame: ReturnType<typeof freezeStack>,
  families: Map<string, string>,
  first: boolean,
): Gap {
  if (row.possible.has(truth)) return 'reachable';
  const when = frame.docs.get(row.meeting)!.when;
  const created = frame.active.get(truth)?.createdAt;
  if (!created || (first && created >= when)) return 'unavailableCatalog';
  const peers = frame.refs.filter((r) => {
    const d = frame.docs.get(r.meetingId);
    return (
      d &&
      r.kind === 'project' &&
      r.scopeId === truth &&
      families.get(d.id) !== families.get(row.meeting) &&
      (!first || d.when < when)
    );
  });
  if (!peers.length) return 'noEarlierSource';
  if (
    !peers.some(
      (r) =>
        r.boundAt &&
        r.boundAt >= created &&
        r.boundAt >= frame.docs.get(r.meetingId)!.when &&
        (!first || r.boundAt < when),
    )
  )
    return 'noBinding';
  return 'filtered';
}
function totals(rows: (Trial & { truth?: string; gap?: Gap })[]) {
  const gaps = emptyGaps();
  for (const row of rows) if (row.gap) gaps[row.gap]++;

  const report = (arm: Arm) => {
    const rank = counts(),
      read = counts();
    let offered = 0,
      recovered = 0,
      lost = 0;
    for (const row of rows) {
      const t = row.truth;
      const outcome = (choice?: string) =>
        !choice ? 'abstain' : !t ? 'unknown' : t === choice ? 'hit' : 'conflict';
      rank[outcome(row.ranks[arm].winner)]++;
      const answer = row.answers[arm];
      if (answer) {
        read[outcome(answer.choice)]++;
        if (answer.invalid) read.invalid++;
      }
      if (t && row.ranks[arm].cards.some((c) => c.scope === t)) offered++;
      if (!t) continue;
      const before = row.ranks.nearest.winner === t,
        after = row.ranks[arm].winner === t;
      if (before && !after) lost++;
      if (!before && after) recovered++;
    }
    return { rank, read, offered, recovered, lost };
  };
  return {
    total: rows.length,
    gaps,
    reference: rows.filter((r) => r.truth).length,
    reachable: rows.filter((r) => r.truth && r.possible.has(r.truth)).length,
    withFacts: rows.filter((r) => r.facts).length,
    recent: report('recent'),
    nearest: report('nearest'),
    profile: report('profile'),
    memory: report('memory'),
  };
}

// Only a held-out, time-valid source can supply a project. Grouping is by
// historical binding, never by a target prediction or the current project name.
export async function budgetTrial(
  input: LanguageInput,
  base: Record<'first' | 'back', Proposal[]>,
  encode: LocalEncoder,
  triggered: ReadonlySet<string>,
  judge?: Judge,
  targets?: ReadonlySet<string>,
) {
  const docs = new Map(input.docs.filter((d) => d.workspace === input.workspace).map((d) => [d.id, d]));
  const notes = (first: boolean) =>
    new Map(
      [...docs].map(([id, d]) => {
        const record = recordFor(input, d, first);
        return [id, record.stage ? record.lines : []];
      }),
    );
  const early = notes(true),
    late = notes(false);
  const extra = new Set(
    [...early.values(), ...late.values()].filter((v) => v.length).map((v) => v.join('\n')),
  );
  const vectors = new Map<string, number[]>();
  const predict = await businessMemory(
    input,
    async (texts) => {
      const keys = [...new Set([...texts, ...extra])];
      const chunks = await encode(keys);
      if (chunks.length !== keys.length) throw Error('missing memory vectors');
      keys.forEach((key, i) => vectors.set(key, unit(chunks[i])));
      return chunks.slice(0, texts.length);
    },
    triggered,
  );
  const archive = new Map(
    [...docs].map(([id, d]) => {
      const body = clean(d.text);
      return [id, { id, when: d.when, body: vectors.get(body) ?? [], raw: excerpts(body) }];
    }),
  );
  function prepare(first: boolean) {
    const notes = first ? early : late;
    const snapshot = predict(first, true, true, 'pool');
    const rows: Trial[] = snapshot.map((r) => {
      const meeting = r.meeting;
      const current = archive.get(meeting)!;
      const assignments = r.project.assignments!;
      const groups = new Map<string, Source[]>();
      for (const [id, scope] of assignments) {
        const entry = archive.get(id)!;
        const at = input.finished.get(id);
        const facts = !first || (at && at < current.when) ? notes.get(id)! : [];
        const projected = facts.length ? vectors.get(facts.join('\n')) : undefined;
        const state = projected?.length ? unit([entry.body, projected]) : entry.body;
        const items = groups.get(scope) ?? [];
        items.push({ ...entry, scope, facts, state });
        groups.set(scope, items);
      }
      const get = (arm: Arm) => rank(groups, current.body, arm);
      return {
        meeting,
        possible: new Set(groups.keys()),
        facts: [...groups.values()].some((g) => g.some((s) => s.facts.length)),
        current: notes.get(meeting)!.length ? notes.get(meeting)! : current.raw,
        ranks: {
          recent: get('recent'),
          nearest: get('nearest'),
          profile: get('profile'),
          memory: get('memory'),
        },
        answers: {},
      };
    });
    // Use the same meetings, number of alternatives and one call in each arm.
    const sample = judge
      ? rows
          .filter(
            (r) =>
              (!targets || targets.has(r.meeting)) &&
              r.current.length &&
              arms.every((a) => r.ranks[a].cards.length),
          )
          .sort((a, b) => hash(a.meeting).localeCompare(hash(b.meeting)))
          .slice(0, 24)
      : [];
    return { rows, sample, first };
  }
  const passes = [prepare(true), prepare(false)];
  const requests = passes.flatMap((set) =>
    set.sample.flatMap((row) => {
      const size = Math.min(...arms.map((a) => row.ranks[a].cards.length));
      return arms.map((arm) => {
        const key = (v: Pick) => hash(row.meeting + '|' + v.scope);
        const cards = row.ranks[arm].cards.slice(0, size).sort((a, b) => key(a).localeCompare(key(b)));
        const prompt = {
          本场: row.current,
          候选: Object.fromEntries(cards.map((c, i) => [letters[i], c.lines])),
        };
        return { row, arm, cards, prompt };
      });
    }),
  );
  if (judge && requests.length) {
    const answers = await judge(requests.map((r) => r.prompt));
    if (answers.length !== requests.length) throw Error('incomplete memory reader');
    requests.forEach(({ row, arm, cards }, i) => {
      const key = answers[i].trim();
      const choice = /^[ABC]$/.test(key) ? cards[letters.indexOf(key)]?.scope : undefined;
      row.answers[arm] = { choice, invalid: !choice && key !== '0' };
    });
  }
  const mentions = transcriptMentions(input);
  const families = meetingFamilies(
    [...docs.values()].map((d) => ({ id: d.id, text: clean(d.text) })),
    new Map([...docs.values()].map((d) => [d.id, d.family ?? d.id])),
  );
  function evaluate({ rows, sample, first }: (typeof passes)[number]) {
    const frame = freezeStack(
      { ...input, roots: new Set<string>() },
      [{ name: 'base', rows: first ? base.first : base.back }],
      first,
    );
    const graded = rows.map((r) => {
      const ids = new Set(
        frame.refs.filter((t) => t.kind === 'project' && t.meetingId === r.meeting).map((t) => t.scopeId),
      );
      const truth = ids.size === 1 ? [...ids][0] : undefined;
      return {
        ...r,
        truth,
        gap: truth ? evidenceGap(r, truth, frame, families, first) : undefined,
        sampled: sample.includes(r),
        blank: !frame.kept.has(r.meeting),
        unnamed: !!truth && input.finished.has(r.meeting) && !mentions(r.meeting, frame.active.get(truth)!),
      };
    });
    const blank = graded.filter((r) => r.blank);
    return {
      covered: frame.kept.size,
      all: totals(graded),
      blank: totals(blank),
      unnamed: totals(blank.filter((r) => r.unnamed)),
      read: totals(graded.filter((r) => r.sampled)),
      readBlank: totals(blank.filter((r) => r.sampled)),
    };
  }
  return {
    first: evaluate(passes[0]),
    back: evaluate(passes[1]),
    calls: requests.length,
    stageTexts: extra.size,
  };
}
