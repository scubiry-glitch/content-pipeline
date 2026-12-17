import type { businessMemory } from '../../src/modules/meeting-notes/scope/businessMemory.js';
import type { LanguageInput } from '../../src/modules/meeting-notes/scope/projectLanguage.js';
import { transcriptMentions } from './meeting-project-recall.js';
import { freezeStack } from './meeting-stack.js';

type Rows = ReturnType<Awaited<ReturnType<typeof businessMemory>>>;
type LinkedMeeting = {
  meeting: string;
  body?: string;
  stage?: string;
  actor?: string;
  agreed?: string;
  shortlist: string[];
  stagePool: string[];
  bodyShortlist: string[];
  bodyPool: string[];
};

// A match measures whether the held-out meetings share a project. It does
// not imply that the historical project name was available for assignment.
export function gradeLinks(input: LanguageInput, stage: Rows, body: Rows, first: boolean) {
  const originals = new Map(body.map((r) => [r.meeting, r.links]));
  const rows: LinkedMeeting[] = stage.map(({ meeting, links }) => {
    const original = originals.get(meeting)!;
    return {
      meeting,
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
    function check(key: Exclude<keyof LinkedMeeting, 'meeting'>) {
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
    return {
      total: sample.length,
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
