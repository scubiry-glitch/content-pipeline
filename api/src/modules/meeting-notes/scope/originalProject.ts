import { buildStage0 } from '../runs/staged/stage0.js';
import { visibleActivityTurns } from './activityTurns.js';
import { readCaptured } from './deliveryScopes.js';
import type { DeliveryScope } from './deliveryGrowth.js';
import { tokenized } from './projectAgenda.js';
import { veto as vetoProject } from './projectProof.js';
import { eligibleSubject } from './scopeDiscovery.js';
import { generic as genericScope } from './scopeEvidence.js';
import { meetingHeading, type MeetingClue } from './subjectGrowth.js';
import type { SuggestDb } from './suggestRepository.js';

type Scope = DeliveryScope & { createdAt?: string };
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const compact = (s: string) => s.replace(/[\p{P}\p{S}\s\d]/gu, '');
const mentioned = (heading: string, s: Scope) =>
  s.kind === 'project' && norm(s.name).length >= 2 && heading.includes(norm(s.name));

// The original heading can nominate one existing project. Two separate turns
// must corroborate it. Never use a generated title, summary, or historical label.
export function originalProject(title: string, content: string, scopes: Scope[]) {
  const heading = norm(meetingHeading(title));
  if (!heading || vetoProject.test(norm(title))) return;
  const rawTitle = norm(title);
  const matches = scopes.filter((s) => mentioned(rawTitle, s));
  if (matches.length !== 1) return;
  const [project] = matches;
  const name = norm(project.name);
  if (
    name.length < 3 ||
    genericScope.test(name) ||
    project.status !== 'active' ||
    project.deliveryOrigin ||
    project.commissionKey ||
    !eligibleSubject(name, heading, heading) ||
    !tokenized(heading).has(name) ||
    scopes.some((s) => s !== project && (s.parentId === project.id || norm(s.name).includes(name)))
  )
    return;
  const text = norm(content.replace(/<!--[\s\S]*?(?:-->|$)/g, ' '));
  if (!text.includes(name)) return;
  // A visible rejection still counts outside the recorded speech.
  if (text.split(/[。!?;\n]/).some((part) => part.includes(name) && vetoProject.test(part))) return;
  const witnesses = new Map<string, number>();
  for (const turn of visibleActivityTurns(content, buildStage0({ content }).turns)) {
    for (const part of norm(turn.text).split(/[。!?;\n]/)) {
      if (!part.includes(name)) continue;
      if (
        (heading !== name && part.includes(heading)) ||
        !eligibleSubject(name, part, part) ||
        !tokenized(part).has(name)
      )
        continue;
      const context = compact(part.replaceAll(name, ''));
      if (context.length < 4 || witnesses.has(context)) continue;
      witnesses.set(context, turn.n);
    }
  }
  if (new Set(witnesses.values()).size >= 2) return project.id;
}

export async function readOriginalProjects(
  db: SuggestDb,
  workspace: string,
  meetings: MeetingClue[],
  scopes: Scope[],
  captured?: Awaited<ReturnType<typeof readCaptured>>,
) {
  const result = { first: new Map<string, string>(), back: new Map<string, string>() };
  const docs = new Map(meetings.filter((m) => m.ingestedAt).map((m) => [m.id, m.ingestedAt!]));
  if (
    !workspace ||
    !docs.size ||
    !scopes.some((s) => s.kind === 'project' && s.status === 'active' && norm(s.name).length >= 3)
  )
    return result;
  const runs = captured ?? (await readCaptured(db, workspace, [...docs.keys()]));
  // Use all names only to narrow the body read. Recheck eligibility independently for each pass.
  const candidates = runs.filter((r) => {
    const heading = norm(r.title ?? '');
    return (
      r.workspace === workspace &&
      docs.has(r.meeting) &&
      r.runId &&
      r.at >= docs.get(r.meeting)! &&
      heading &&
      scopes.some((s) => mentioned(heading, s))
    );
  });
  const ids = [...new Set(candidates.map((r) => r.meeting))];
  if (!ids.length) return result;
  const { rows } = await db.query(
    `SELECT id,content FROM assets WHERE workspace_id=$1 AND id=ANY($2::text[])
 AND is_hidden IS NOT TRUE AND is_deleted IS NOT TRUE AND metadata->>'archived' IS DISTINCT FROM 'true'
 AND confidentiality IN ('public','internal')`,
    [workspace, ids],
  );
  for (const { id, content } of rows) {
    if (typeof content !== 'string' || !docs.has(id)) continue;
    for (const pass of ['first', 'back'] as const) {
      const matching = candidates.filter((r) => r.meeting === id && (pass === 'first' ? r.first : r.last));
      if (matching.length !== 1) continue;
      const available =
        pass === 'first' ? scopes.filter((s) => s.createdAt && s.createdAt < docs.get(id)!) : scopes;
      const scope = originalProject(matching[0].title!, content, available);
      if (scope) result[pass].set(id, scope);
    }
  }
  return result;
}
