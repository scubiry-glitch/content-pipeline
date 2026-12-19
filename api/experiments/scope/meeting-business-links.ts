import type { businessMemory } from './models/businessMemory.js';
import type { LanguageInput } from '../../src/modules/meeting-notes/scope/projectLanguage.js';
import { transcriptMentions } from '../../scripts/knowledge/meeting-project-recall.js';
import { freezeStack } from '../../scripts/knowledge/meeting-stack.js';

// Probability of seeing at least one verified peer in up to three uniform draws.
export function randomHit(total: number, matches: number) {
  let miss = 1;
  for (let i = 0; i < Math.min(total, 3); i++) miss *= Math.max(0, total - matches - i) / (total - i);
  return 1 - miss;
}

type Rows = ReturnType<Awaited<ReturnType<typeof businessMemory>>>;
type LinkedMeeting = {
  semanticSix: string[];
  unionSix: string[];
  hearing: Rows[number]['project']['hearing'];
  proposed?: string;
  meeting: string;
  body?: string;
  stage?: string;
  actor?: string;
  agreed?: string;
  shortlist: string[];
  work: string[];
  mixed: string[];
  lexical: string[];
  diverse: string[];
  stagePool: string[];
  bodyShortlist: string[];
  bodyPool: string[];
};

// A match measures whether the held-out meetings share a project. It does
// not imply that the historical project name was available for assignment.
export function gradeLinks(input: LanguageInput, stage: Rows, body: Rows, first: boolean) {
  const originals = new Map(body.map((r) => [r.meeting, r]));
  const rows: LinkedMeeting[] = stage.map(({ meeting, links }) => {
    const { links: original, passages, semanticSix, unionSix, project } = originals.get(meeting)!;
    return {
      meeting,
      semanticSix,
      unionSix,
      hearing: project.hearing,
      proposed: project.corroborated,
      work: passages?.work ?? [],
      mixed: passages?.mixed ?? [],
      lexical: passages?.lexical ?? [],
      diverse: passages?.diverse ?? [],
      body: original.nearest,
      bodyShortlist: original.shortlist,
      bodyPool: original.pool,
      stagePool: links.pool,
      stage: links.nearest,
      actor: links.actor,
      agreed: original.nearest === links.nearest ? original.nearest : undefined,
      shortlist: links.shortlist,
    };
  });
  const trace = traceDossiers(
    rows,
    new Map(input.docs.filter((d) => d.workspace === input.workspace).map((d) => [d.id, d.day])),
  );
  const { refs, docs, active } = freezeStack({ ...input, roots: new Set<string>() }, [], first);
  const mentions = transcriptMentions(input);
  const projects = new Map<string, Set<string>>();
  for (const r of refs) {
    if (r.kind !== 'project' || !docs.has(r.meetingId)) continue;
    const set = projects.get(r.meetingId) ?? new Set<string>();
    set.add(r.scopeId);
    projects.set(r.meetingId, set);
  }
  const single = (id: string) => {
    const set = projects.get(id);
    return set?.size === 1 ? [...set][0] : undefined;
  };
  const unnamed = rows.filter(({ meeting }) => {
    const id = single(meeting);
    return id && (!first || input.finished.has(meeting)) && !mentions(meeting, active.get(id)!);
  });
  const unregistered = unnamed.filter(({ meeting }) => {
    const created = active.get(single(meeting)!)?.createdAt;
    const when = docs.get(meeting)?.when;
    return !!created && !!when && created >= when;
  });
  function group(sample: LinkedMeeting[]) {
    function check(key: Exclude<keyof LinkedMeeting, 'meeting' | 'hearing' | 'proposed'>) {
      const counts = { same: 0, different: 0, unknown: 0, none: 0 };
      for (const r of sample) {
        const value = r[key];
        const candidates = Array.isArray(value) ? value : value ? [value] : [];
        const target = single(r.meeting);
        const sources = candidates.map(single);
        if (!sources.length) counts.none++;
        else if (target && sources.includes(target)) counts.same++;
        else if (!target || sources.includes(undefined)) counts.unknown++;
        else counts.different++;
      }
      return counts;
    }
    const hearing = {
      action: 0,
      available: 0,
      nearest: 0,
      contrast: 0,
      ready: 0,
      supported: 0,
      absent: 0,
      unknown: 0,
      wrong: 0,
      repairable: 0,
    };
    let expected = 0;
    const delta = { recovered: 0, displaced: 0, retained: 0 };
    for (const r of sample) {
      const target = single(r.meeting);
      const h = r.hearing;
      if (h) {
        hearing.action++;
        if (h.nearest.length) hearing.available++;
        if (target && h.nearest.includes(target)) hearing.nearest++;
        if (target && h.contrast.includes(target)) hearing.contrast++;
        if (h.ready) {
          hearing.ready++;
          if (!target) hearing.unknown++;
          else if (h.contrast.includes(target)) hearing.supported++;
          else hearing.absent++;
        }
      }
      if (!target) continue;
      if (r.proposed && r.proposed !== target) {
        hearing.wrong++;
        if (h?.ready && h.contrast.includes(target)) hearing.repairable++;
      }
      expected += randomHit(r.bodyPool.length, r.bodyPool.filter((id) => single(id) === target).length);
      const found = (ids: string[]) => ids.some((id) => single(id) === target);
      const base = found(r.bodyShortlist),
        now = found(r.mixed);
      if (base && now) delta.retained++;
      else if (base) delta.displaced++;
      else if (now) delta.recovered++;
    }
    return {
      total: sample.length,
      dossiers: trace(sample, single),
      semanticSix: check('semanticSix'),
      unionSix: check('unionSix'),
      hearing,
      delta,
      expected,
      work: check('work'),
      mixed: check('mixed'),
      lexical: check('lexical'),
      diverse: check('diverse'),
      body: check('body'),
      bodyShortlist: check('bodyShortlist'),
      bodyPool: check('bodyPool'),
      stagePool: check('stagePool'),
      stage: check('stage'),
      actor: check('actor'),
      agreed: check('agreed'),
      shortlist: check('shortlist'),
    };
  }
  return { all: group(rows), unnamed: group(unnamed), unregistered: group(unregistered) };
}

type Trace = Pick<LinkedMeeting, 'meeting' | 'bodyPool' | 'bodyShortlist'>;
// Freeze one pair of related sources before revealing any project labels.
// Both must qualify for this target, even if one retrieved the other earlier.
export function traceDossiers(rows: Trace[], days: ReadonlyMap<string, string>) {
  const byId = new Map(rows.map((r) => [r.meeting, r]));
  const links = new Map(
    rows.map((r) => {
      const ids = [...new Set(r.bodyShortlist)].filter(
        (id) =>
          id !== r.meeting && r.bodyPool.includes(id) && days.get(id) && days.get(id) !== days.get(r.meeting),
      );
      const pairs = ids.flatMap((a, i) =>
        ids
          .slice(i + 1)
          .filter(
            (b) =>
              days.get(a) !== days.get(b) &&
              (byId.get(a)?.bodyShortlist.includes(b) || byId.get(b)?.bodyShortlist.includes(a)),
          )
          .map((b) => [a, b]),
      );
      return [r.meeting, pairs];
    }),
  );
  return (sample: Trace[], single: (id: string) => string | undefined) => {
    const c = {
      total: sample.length,
      anyDay: 0,
      twoDays: 0,
      inThree: 0,
      supported: 0,
      consistent: 0,
      conflict: 0,
      unknown: 0,
      competing: 0,
    };
    for (const r of sample) {
      const target = single(r.meeting);
      const matches = (ids: string[]) =>
        new Set(
          ids
            .filter(
              (id) => target && single(id) === target && days.get(id) && days.get(id) !== days.get(r.meeting),
            )
            .map((id) => days.get(id)),
        ).size;
      const n = matches(r.bodyPool);
      if (n) c.anyDay++;
      if (n >= 2) c.twoDays++;
      if (matches(r.bodyShortlist) >= 2) c.inThree++;
      const pairs = links.get(r.meeting)!;
      if (pairs.length > 1) c.competing++;
      if (pairs.length !== 1) continue;
      c.supported++;
      const labels = [target, ...pairs[0].map(single)];
      if (labels.includes(undefined)) c.unknown++;
      else if (new Set(labels).size === 1) c.consistent++;
      else c.conflict++;
    }
    return c;
  };
}
