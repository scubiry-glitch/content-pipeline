import { evolutionFamilies, type EvolutionInput } from '../../../scripts/knowledge/scope/evolutionGraph.js';

type Batch = Pick<EvolutionInput, 'docs' | 'workspace' | 'runs'>;
export type ActionSample = {
  workspace: string;
  meeting: string;
  key: string;
  quote: string;
  turn: number;
  at: string;
  vector: number[];
};
type Match = { current: string; previous: string; score: number };
type Link = {
  meeting: string;
  source: string;
  competing: boolean;
  pairs: Match[];
  nearest: string;
  nearestKey: string;
};
const norm = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .toLowerCase();
const day = (s: string) => Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
type Step = { index: number; score: number; tied: boolean };
function offer(best: Map<number, Step>, id: number, index: number, score: number) {
  if (score <= 0) return;
  const prior = best.get(id);
  if (!prior || score > prior.score) best.set(id, { index, score, tied: false });
  else if (score === prior.score) prior.tied = true;
}

// Each current action picks among all eligible earlier actions. Its choice must also
// prefer that action among the current meeting's items. No future meetings in that check.
export function parallelActions(input: Batch, samples: ActionSample[]) {
  const { workspace, runs } = input;
  if (!workspace) throw Error('workspace required');
  const docs = input.docs.filter((d) => d.workspace === workspace);
  const byId = new Map(docs.map((d) => [d.id, d]));
  if (byId.size !== docs.length) throw Error('duplicate meeting');
  const families = evolutionFamilies(docs);
  const seen = new Set<string>();
  const actions = samples
    .filter(
      (a) =>
        a.workspace === workspace &&
        byId.has(a.meeting) &&
        norm(a.quote) &&
        Number.isInteger(a.turn) &&
        a.turn > 0,
    )
    .sort((a, b) => a.key.localeCompare(b.key));
  const group = new Map<string, number[]>();
  const vectors = actions.map((a, i) => {
    if (!a.key || seen.has(a.key)) throw Error('ambiguous action');
    seen.add(a.key);
    group.set(a.meeting, [...(group.get(a.meeting) ?? []), i]);
    const length = Math.sqrt(a.vector.reduce((sum, n) => sum + n * n, 0));
    if (a.vector.length !== actions[0].vector.length || !Number.isFinite(length) || !length)
      throw Error('invalid vector');
    return Float64Array.from(a.vector, (n) => n / length);
  });
  const first: Link[] = [],
    back: Link[] = [];
  for (const d of docs) {
    const local = group.get(d.id);
    if (!local || !day(d.day)) continue;
    const cutoff = runs.get(d.id);
    const known = (t: string) => !!(t && cutoff && t <= cutoff);
    const now = new Map<number, Step>(),
      past = new Map<number, Step>();
    const reverseNow = new Map<number, Step>(),
      reversePast = new Map<number, Step>();
    for (const origin of docs) {
      if (families.get(origin.id) === families.get(d.id) || !day(origin.day) || origin.day === d.day)
        continue;
      const available = known(d.when) && known(origin.when) && origin.when < d.when && origin.day < d.day;
      for (const j of group.get(origin.id) ?? []) {
        const b = vectors[j];
        for (const i of local) {
          const a = vectors[i];
          let score = 0;
          for (let k = 0; k < a.length; k++) score += a[k] * b[k];
          offer(now, i, j, score);
          offer(reverseNow, j, i, score);
          if (available && known(actions[j].at) && known(actions[i].at)) {
            offer(past, i, j, score);
            offer(reversePast, j, i, score);
          }
        }
      }
    }
    function collect(forward: Map<number, Step>, reverse: Map<number, Step>, out: Link[]) {
      const selected = [...forward]
        .filter(([i, x]) => {
          const other = reverse.get(x.index);
          return !x.tied && other && !other.tied && other.index === i;
        })
        .sort(([i, a], [j, b]) => b.score - a.score || i - j);
      const sources = new Map<string, Match[]>();
      const counted = new Set<string>();
      const signatures = (a: ActionSample) => [
        JSON.stringify([a.meeting, a.turn]),
        JSON.stringify([a.meeting, norm(a.quote)]),
      ];
      for (const [i, { index: j, score }] of selected) {
        const x = actions[i],
          y = actions[j];
        const keys = [...signatures(x), ...signatures(y)];
        if (keys.some((k) => counted.has(k))) continue;
        keys.forEach((k) => counted.add(k));
        const rows = sources.get(y.meeting) ?? [];
        rows.push({ current: x.key, previous: y.key, score });
        sources.set(y.meeting, rows);
      }
      if (!sources.size) return;
      const ranked = [...sources].sort((a, b) => b[1].length - a[1].length || b[1][0].score - a[1][0].score);
      const [source, pairs] = ranked[0];
      const nearest = actions[selected[0][1].index];
      out.push({
        meeting: d.id,
        source,
        pairs,
        competing: pairs.length === ranked[1]?.[1].length,
        nearest: nearest.meeting,
        nearestKey: nearest.key,
      });
    }
    collect(now, reverseNow, back);
    collect(past, reversePast, first);
  }
  return { first, back };
}
