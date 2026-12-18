import { labelledSpeech } from '../../src/modules/meeting-notes/scope/activityTurns.js';
import type { readAttendees } from './meeting-relations.js';
import type { Teams } from './meeting-team-control.js';
import type { kernel } from '../../src/modules/meeting-notes/scope/projectResidual.js';
import { identifiableName } from '../../src/modules/meeting-notes/review/participantLane.js';
import type { Stage0Result } from '../../src/modules/meeting-notes/runs/staged/stage0.js';

type Person = Awaited<ReturnType<typeof readAttendees>>[number];
type Row = {
  meeting: string;
  projects: { id: string; name: string }[];
  example?: { at: string };
};
type Doc = { id: string; workspace: string; when: string };
type Prior = { index: number; project: string; time: number; operator: boolean };
const counts = () => ({ hit: 0, different: 0, unknown: 0, veto: 0 });
type Grade = (counter: ReturnType<typeof counts>, p?: string) => void;
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();

// Only a comparison signal. Local channel keys and apparent names can
// never provide a person ID or satisfy the independent attendance test.
export function speakerLabels(source: Stage0Result, turns: Stage0Result['turns']) {
  const used = new Set(turns.flatMap(labelledSpeech).map((t) => t.speaker));
  return new Set(
    source.speakers
      .filter((s) => used.has(s.key))
      .map((s) => norm(identifiableName(s.label)))
      .filter((n) => n.length >= 2),
  );
}

function intersect(a: Set<string>, b: Set<string>) {
  return [...a].filter((p) => b.has(p));
}

export function prepareRoster(
  docs: Doc[],
  rows: Row[],
  first: boolean,
  spoken: ReturnType<typeof kernel>,
  speech: ReadonlyMap<string, string>,
  labels: ReadonlyMap<string, Set<string>>,
  attendees: Person[] = [],
  teams?: Teams,
) {
  const team = first ? teams?.first : teams?.back;
  const people = docs.map((d, i) => {
    const at = rows[i].example?.at;
    const members = attendees.filter(
      (p) =>
        p.workspace === d.workspace &&
        p.meeting === d.id &&
        p.person &&
        (!first || (p.dated && p.at && p.at >= d.when)),
    );
    const actions = team?.get(d.id) ?? [];
    return {
      members,
      at,
      labels: labels.get(d.id) ?? new Set<string>(),
      actions,
    };
  });
  // Choose the raw nearest neighbour without labels, stage availability,
  // person overlap or bindings. No second choice when the source fails.
  const frozen = docs.map((d, i) => {
    const q = people[i];
    const scores = spoken.row(i);
    let best = 0,
      j = -1;
    for (const [k, s] of docs.entries()) {
      if (i === k || d.workspace !== s.workspace || !s.when || (first && s.when >= d.when)) continue;
      if (scores[k] > best) {
        j = k;
        best = scores[k];
      } else if (scores[k] === best) j = -1;
    }
    if (j === -1) return;
    const s = people[j];
    const current = q.members.filter((p) => !first || (q.at && p.at && p.at <= q.at));
    const members = s.members.filter((p) => !first || (p.at && p.at < d.when));
    const shared = intersect(new Set(current.map((p) => p.person)), new Set(members.map((p) => p.person)));
    const actors =
      !first || (s.at && s.at < d.when)
        ? q.actions.filter((a) => s.actions.some((b) => b.actor === a.actor))
        : [];
    const distinct = actors.filter((a) =>
      s.actions.some(
        (b) =>
          b.actor === a.actor &&
          b.role === a.role &&
          !a.quote.includes(b.quote) &&
          !b.quote.includes(a.quote),
      ),
    );

    const traced = shared.filter(
      (id) =>
        members.some((p) => p.person === id && p.linked) && current.some((p) => p.person === id && p.linked),
    );
    const matchesRole = (id: string) => distinct.some((a) => a.actor !== id);
    const different = (id: string) => actors.some((a) => a.actor !== id);
    const names = rows[i].projects.filter(
      (p) => norm(p.name).length >= 2 && speech.get(docs[j].id)?.includes(norm(p.name)),
    );
    return {
      j,
      cross: shared.some(different),
      separate: shared.some(matchesRole),
      linked: traced.some(different),
      samePair: traced.some(matchesRole),
      labels: intersect(q.labels, s.labels).length >= 2,
      pair: shared.length >= 2,
      named: names.length === 1 ? names[0].id : undefined,
    };
  });
  return () => {
    const out = {
      attendees: 0,
      cross: 0,
      missing: 0,
      uncommon: counts(),
      common: counts(),
      tied: counts(),
      coveredUncommon: counts(),
      earlier: counts(),
      apart: counts(),
      operator: counts(),
      linked: counts(),
      independent: counts(),
      stable: counts(),
      named: counts(),
      pair: counts(),
      labels: counts(),
      reciprocal: 0,
      projects: 0,
      sources: 0,
    };
    const projects = new Set<string>(),
      sources = new Set<number>();
    function check(
      i: number,
      covered: boolean,
      ranked: Prior[],
      grade: Grade,
      time: number,
      deny: ReadonlySet<string>,
    ) {
      const r = frozen[i];
      const q = people[i];
      if (!covered && q.members.some((p) => !first || (q.at && p.at && p.at <= q.at))) out.attendees++;
      if (!r) return;
      const s = ranked.find((v) => v.index === r.j);
      if (!covered) {
        if (r.labels) grade(out.labels, s?.project);
        if (r.pair) grade(out.pair, s?.project);
      }
      if (!r.cross) return;
      if (!covered) {
        out.cross++;
        if (r.named && !deny.has(docs[r.j].id + ':' + r.named)) grade(out.named, r.named);
        if (!s) out.missing++;
      }
      if (!s) return;
      const freq = new Map<string, number>();
      for (const b of ranked) freq.set(b.project, (freq.get(b.project) ?? 0) + 1);
      const [top, next] = [...freq].sort((a, b) => b[1] - a[1]);
      if (!next || top[1] === next[1]) {
        if (!covered) grade(out.tied, s.project);
        return;
      }
      if (top[0] === s.project) {
        if (!covered) grade(out.common, s.project);
        return;
      }
      if (covered) {
        grade(out.coveredUncommon, s.project);
        return;
      }
      grade(out.uncommon, s.project);
      projects.add(s.project);
      sources.add(r.j);
      out.projects = projects.size;
      out.sources = sources.size;
      if (frozen[r.j]?.j === i) out.reciprocal++;
      else if (docs[r.j].when < docs[i].when && r.separate) {
        grade(out.independent, s.project);
        if (s.operator && r.samePair) grade(out.stable, s.project);
      }
      if (docs[r.j].when < docs[i].when) grade(out.earlier, s.project);
      if (s.operator) grade(out.operator, s.project);
      if (r.linked) grade(out.linked, s.project);
      if (Math.abs(time - s.time) >= 86_400_000_000) grade(out.apart, s.project);
    }
    return { out, check };
  };
}
