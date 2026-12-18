import type { DatabaseAdapter } from '../types.js';
import type { Frame } from './projection.js';
import { readFrames } from './read.js';
import { projectReach, sampleQuestions } from './questions.js';

export async function studyMemory(db: DatabaseAdapter, workspace: string) {
  const input = await readFrames(db, workspace, null);
  if (!input) throw Error('Missing frames');
  const frames = input.snapshot();
  const manual = await manualProjects(db, workspace, frames);
  const excluded = new Set(frames.filter((f) => f.events.length).map((f) => f.id));
  const sample = sampleQuestions(frames, workspace, excluded);
  return {
    truncated: input.truncated,
    meetings: frames.length,
    excluded: excluded.size,
    sample: sample.length,
    options: sample.reduce((n, q) => n + q.ids.length, 0),
    withReports: sample.filter((q) => q.trial.C.options.some((o) => o.detail.includes('此前汇报 '))).length,
    manualScope: sample.filter((q) => manual.has(q.meetingId)).length,
    reachableScope: sample.filter((q) => q.projects.includes(manual.get(q.meetingId) ?? '')).length,
    chronological: projectReach(frames, workspace, manual),
    observed: projectReach(frames, workspace, manual, input.snapshot),
  };
}

export async function manualProjects(db: DatabaseAdapter, workspace: string, frames: Frame[]) {
  const bindings = await db.query(
    `SELECT b.meeting_id::text AS mid,b.scope_id FROM mn_scope_members b JOIN mn_scopes s
 ON s.workspace_id=$1 AND s.id=b.scope_id AND s.status='active' AND s.kind='project'
 WHERE b.workspace_id=$1 AND b.meeting_id::text=ANY($2::text[]) AND b.bound_by IS NOT NULL`,
    [workspace, frames.map((f) => f.id)],
  );
  const manual = new Map<string, string>();
  for (const b of bindings.rows) {
    if (frames.find((f) => f.id === b.mid)?.projects.length === 1) manual.set(b.mid, b.scope_id);
  }
  return manual;
}
