import type { prepareRoster } from './meeting-attendance-control.js';
import { prepareTeam, type Teams } from './meeting-team-control.js';
import { topicComparison, type Topic } from './meeting-topic-control.js';
import type { kernel } from '../../src/modules/meeting-notes/scope/projectResidual.js';
import type { freezeStack } from './meeting-stack.js';

type Input = Parameters<typeof freezeStack>[0];
type Scored = { project: string; score: number };
type Prior = Scored & { index: number; time: number; stage: number; operator: boolean };
type Query = {
  meeting: string;
  when: string;
  available: Set<string>;
  speech: Float64Array;
  stage?: Float64Array;
};
const day = 86_400_000_000;
// readReplayFeedback emits fixed-width UTC timestamps with microsecond precision.
function micros(at: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(at)) return NaN;
  const value = Date.parse(at) * 1000 + Number(at.slice(-4, -1));
  return Number.isSafeInteger(value) ? value : NaN;
}
const counts = () => ({ hit: 0, different: 0, unknown: 0, veto: 0 });
const holdout = () => ({ total: 0, full: 0, day: 0, matched: 0, retained: 0 });
const order = (a: Scored, b: Scored) => b.score - a.score;

function winner(rows: Prior[]) {
  const first = rows[0];
  if (!first || first.score <= 0) return;
  if (rows.some((r) => r.score === first.score && r.project !== first.project)) return;
  return first.project;
}

// Probability of a strict project win after uniform sampling without
// replacement within each project. Uninformative scores still take a slot.
// For each tied block, all higher scores must have been skipped. Within
// the block, skip every rival and select at least one matching source.
export function matchedHit(ranked: Scored[], keep: Map<string, number>, actual: string) {
  if (!keep.get(actual)) return 0;
  const left = new Map<string, number>();
  for (const { project } of ranked) left.set(project, (left.get(project) ?? 0) + 1);
  let survival = 1,
    expected = 0;
  for (let i = 0; i < ranked.length && survival > 0; ) {
    const score = ranked[i].score;
    if (score <= 0) break;
    let own = 1,
      rival = 1;
    while (i < ranked.length && ranked[i].score === score) {
      const p = ranked[i++].project;
      const n = left.get(p)!;
      const skip = Math.max(0, n - (keep.get(p) ?? 0)) / n;
      if (p === actual) own *= skip;
      else rival *= skip;
      left.set(p, n - 1);
    }
    expected += survival * rival * (1 - own);
    survival *= rival * own;
  }
  return expected;
}

function compare(out: ReturnType<typeof holdout>, rows: Prior[], actual: string, time: number) {
  const far = rows.filter((r) => Math.abs(time - r.time) >= day);
  const keep = new Map<string, number>();
  for (const { project } of far) keep.set(project, (keep.get(project) ?? 0) + 1);
  out.total++;
  if (keep.has(actual)) out.retained++;
  if (winner(rows) === actual) out.full++;
  if (winner(far) === actual) out.day++;
  out.matched += matchedHit(rows, keep, actual);
}

// The inputs are one earliest upload per family, already isolated by
// workspace. Freeze both queries before unsealing any feedback. A source
// need not have finished analysis to supply its original speech.
export function prepareTransfer(
  docs: Input['docs'],
  rows: { projects: { id: string }[]; example?: { claims: string } }[],
  spoken: ReturnType<typeof kernel>,
  first: boolean,
  topics: (Topic | undefined)[],
  teams: Teams | undefined,
  inspectRoster: ReturnType<typeof prepareRoster>,
) {
  const compareTitles = topicComparison(topics, first);
  const queries: Query[] = docs.map((d, i) => ({
    meeting: d.id,
    when: d.when,
    available: new Set(rows[i].projects.map((p) => p.id)),
    speech: spoken.row(i),
    stage: rows[i].example?.claims ? spoken.probe(rows[i].example!.claims) : undefined,
  }));
  const compareTeam = prepareTeam(queries, first, teams);
  return (covered: ReadonlyMap<string, unknown>, refs: Input['refs'], deny: Input['deny']) => {
    const roster = inspectRoster();
    const team = compareTeam();
    const titles = compareTitles();
    const out = {
      topics: titles.out,
      roster: roster.out,
      team: team.out,
      blank: 0,
      withStage: 0,
      speech: counts(),
      stage: counts(),
      agree: counts(),
      stable: counts(),
      operator: counts(),
      hold: { speech: holdout(), stage: holdout() },
    };
    const labels = queries.map((q) => {
      const values = refs.filter((r) => r.kind === 'project' && r.meetingId === q.meeting);
      return values.length === 1 ? values[0] : undefined;
    });
    for (const [i, q] of queries.entries()) {
      const ranked: Prior[] = [];
      for (const [j, s] of queries.entries()) {
        if (i === j || !spoken.populated(j) || !s.when || (first && s.when >= q.when)) continue;
        const ref = labels[j];
        if (
          !ref?.boundAt ||
          !q.available.has(ref.scopeId) ||
          ref.boundAt < s.when ||
          (first && ref.boundAt >= q.when) ||
          deny.has(s.meeting + ':' + ref.scopeId)
        )
          continue;
        const time = micros(ref.boundAt);
        if (!Number.isFinite(time)) continue;
        ranked.push({
          index: j,
          project: ref.scopeId,
          time,
          operator: ref.confirmed === true,
          score: q.speech[j],
          stage: q.stage?.[j] ?? 0,
        });
      }
      ranked.sort(order);
      const stage = q.stage ? ranked.map((r) => ({ ...r, score: r.stage })).sort(order) : [];
      // Target feedback is confined to scoring and retrospective time strata.
      const actual = labels[i];
      const grade = (counter: ReturnType<typeof counts>, p?: string) => {
        if (!p) return;
        counter[
          deny.has(q.meeting + ':' + p)
            ? 'veto'
            : !actual
              ? 'unknown'
              : actual.scopeId === p
                ? 'hit'
                : 'different'
        ]++;
      };
      const targetTime = actual?.boundAt && actual.boundAt >= q.when ? micros(actual.boundAt) : NaN;
      roster.check(i, covered.has(q.meeting), ranked, grade, targetTime, deny);
      if (covered.has(q.meeting)) continue;
      out.blank++;
      if (q.stage) out.withStage++;
      const a = winner(ranked),
        b = winner(stage);
      const agree = a && a === b ? a : undefined;
      // The second witness must survive removal of the entire 24-hour
      // neighbourhood of the speech winner, without using the target clock.
      const distant =
        agree && ranked[0].score !== ranked[1]?.score
          ? stage.filter((r) => Math.abs(r.time - ranked[0].time) >= day)
          : [];
      const stable = agree && winner(distant) === agree ? agree : undefined;
      const operator =
        stable && ranked[0].operator && winner(distant.filter((r) => r.operator)) === stable
          ? stable
          : undefined;

      team.check(i, ranked, grade, targetTime);
      titles.check(i, q.when, ranked, grade);
      grade(out.speech, a);
      grade(out.stage, b);
      grade(out.agree, agree);
      grade(out.stable, stable);
      grade(out.operator, operator);
      if (!actual?.boundAt || actual.boundAt < q.when || !Number.isFinite(micros(actual.boundAt))) continue;
      const time = micros(actual.boundAt);
      compare(out.hold.speech, ranked, actual.scopeId, time);
      if (q.stage) compare(out.hold.stage, stage, actual.scopeId, time);
    }
    for (const v of [out.hold.speech, out.hold.stage]) v.matched = Number(v.matched.toFixed(6));
    return out;
  };
}
