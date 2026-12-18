import type { teamAssignments } from './meeting-assignment-control.js';

export type Teams = ReturnType<typeof teamAssignments>;
type Team = NonNullable<ReturnType<Teams['first']['get']>>;
type Point = Team[number];
type Query = { meeting: string; when: string; speech: Float64Array };
type Prior = { index: number; project: string; score: number; time: number };
const counts = () => ({ hit: 0, different: 0, unknown: 0, veto: 0 });
type Grade = (counter: ReturnType<typeof counts>, p?: string) => void;

function related(a: Point, b: Point) {
  let n = 0;
  for (const term of a.terms) if (b.terms.has(term) && ++n === 2) return true;
  return false;
}

// Two people require two distinct turns in each meeting. A single quote
// split into two records must not become evidence of joint responsibility.
function strength(a: Team, b: Team, witnesses?: Set<string>) {
  if (!a.some((p) => p.actor !== a[0].actor) || !b.some((p) => p.actor !== b[0].actor))
    return a.some((p) =>
      b.some((q) => p.actor === q.actor && !p.quote.includes(q.quote) && !q.quote.includes(p.quote)),
    )
      ? 1
      : 0;
  const pairs: { left: Point; right: Point; roles: boolean; work: boolean }[] = [];
  let best = 0;
  for (const left of a)
    for (const right of b) {
      if (left.actor !== right.actor || left.quote.includes(right.quote) || right.quote.includes(left.quote))
        continue;
      best ||= 1;
      const roles = left.role === right.role;
      const work = roles && related(left, right);
      for (const other of pairs) {
        if (
          left.actor === other.left.actor ||
          left.turn === other.left.turn ||
          right.turn === other.right.turn ||
          left.quote === other.left.quote ||
          right.quote === other.right.quote
        )
          continue;
        witnesses?.add(JSON.stringify([left.actor, other.left.actor].sort()));
        if (work && other.work) {
          if (!witnesses) return 5;
          best = 5;
        }
        best = Math.max(best, roles && other.roles ? (work || other.work ? 4 : 3) : 2);
      }
      pairs.push({ left, right, roles, work });
    }
  return best;
}

// Project labels never break a tie between source meetings.
function unique(rows: Prior[]) {
  if (rows[0]?.score > 0 && rows[0].score !== rows[1]?.score) return rows[0];
}

export function prepareTeam(queries: Query[], first: boolean, teams?: Teams) {
  const people = first ? teams?.first : teams?.back;
  const points = queries.map((q) => people?.get(q.meeting) ?? []);
  const frozen = queries.map((q, i) => {
    const target = points[i];
    if (!target.length) return;
    const links = new Map<number, number>();
    let best = 0,
      source: number | undefined;
    for (const [j, s] of queries.entries()) {
      if (
        i === j ||
        !points[j].length ||
        !s.when ||
        (first && (s.when >= q.when || points[j][0].at >= q.when))
      )
        continue;
      links.set(j, strength(target, points[j]));
      const score = q.speech[j];
      if (score > best) {
        best = score;
        source = j;
      } else if (score === best) source = undefined;
    }
    return { links, source };
  });
  return () => {
    const out = {
      assigned: 0,
      compared: 0,
      popular: counts(),
      speech: counts(),
      one: counts(),
      pairPopular: counts(),
      pairSpeech: counts(),
      pair: counts(),
      roles: counts(),
      work: counts(),
      both: counts(),
      agreement: counts(),
      blind: counts(),
      separated: counts(),
      projects: 0,
      largest: 0,
      sources: 0,
      recurringSource: 0,
      actorPairs: 0,
      recurringPair: 0,
      reciprocal: 0,
      earlier: 0,
    };
    const distribution = new Map<string, number>();
    const uses = new Map<number, number>();
    const pairs = new Map<string, number>();
    const links = new Map<number, number>();
    function check(i: number, ranked: Prior[], grade: Grade, targetTime: number) {
      const selected = frozen[i];
      if (!selected) return;
      out.assigned++;
      const pool = ranked.filter((r) => selected.links.has(r.index));
      const freq = new Map<string, number>();
      for (const p of pool) freq.set(p.project, (freq.get(p.project) ?? 0) + 1);
      const [top, next] = [...freq].sort((x, y) => y[1] - x[1]);
      if (!next || top[1] === next[1]) return;
      out.compared++;
      grade(out.popular, top[0]);
      // Report only selections away from the most frequent available
      // project. Do not remove it from the ballot or promote a runner-up.
      const pick = (n: number) => {
        const r = unique(pool.filter((p) => selected.links.get(p.index)! >= n));
        return r?.project === top[0] ? undefined : r;
      };
      const speech = pick(0),
        pair = pick(2);
      grade(out.speech, speech?.project);
      grade(out.one, pick(1)?.project);
      grade(out.pair, pair?.project);
      if (pair) {
        grade(out.pairSpeech, unique(pool)?.project);
        grade(out.pairPopular, top[0]);
      }
      grade(out.roles, pick(3)?.project);
      grade(out.work, pick(4)?.project);
      grade(out.both, pick(5)?.project);
      if (!pair || pair.project !== speech?.project) return;
      grade(out.agreement, pair.project);
      distribution.set(pair.project, (distribution.get(pair.project) ?? 0) + 1);
      out.projects = distribution.size;
      out.largest = Math.max(...distribution.values());
      // Tally all valid actor pairs once per target, not once per matching
      // statement. Counts cannot identify the people or the meetings.
      const witnesses = new Set<string>();
      strength(points[i], points[pair.index], witnesses);
      for (const key of witnesses) {
        const n = (pairs.get(key) ?? 0) + 1;
        pairs.set(key, n);
        out.recurringPair = Math.max(out.recurringPair, n);
      }
      out.actorPairs = pairs.size;
      const n = (uses.get(pair.index) ?? 0) + 1;
      uses.set(pair.index, n);
      out.sources = uses.size;
      out.recurringSource = Math.max(out.recurringSource, n);
      if (queries[pair.index].when < queries[i].when) out.earlier++;
      if (links.get(pair.index) === i) out.reciprocal += 2;
      links.set(i, pair.index);
      // The blind source was chosen before reading any bindings, including
      // sources without a project. There is no retry if that source is lost.
      if (selected.source !== pair.index) return;
      grade(out.blind, pair.project);
      // Target timestamp is used only to stratify fixed choices afterwards.
      if (Math.abs(targetTime - pair.time) >= 86_400_000_000) grade(out.separated, pair.project);
    }
    return { out, check };
  };
}
