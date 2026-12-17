import { expect, it } from 'vitest';
import { reviewOf, inbox, type Snapshot } from '../../../src/modules/meeting-notes/scope/review.js';

const base: Snapshot = {
  meetingId: 'm',
  title: '会议',
  meetingDate: null,
  analysis: { state: 'succeeded', runId: 'r', stale: false },
  bindings: [],
  choices: [],
  events: [],
  decisions: [],
  revision: 'v',
};
const project = {
  id: 'a',
  scopeId: 'p',
  name: '项目',
  kind: 'project' as const,
  rank: 1,
  score: 1,
  reasons: [],
  state: 'pending',
};
const items = [
  { ...base, analysis: { state: 'missing', runId: null, stale: false } },
  { ...base, analysis: { ...base.analysis, state: 'failed' } },
  base,
  { ...base, choices: [project, { ...project, id: 'b', scopeId: 'p2' }] },
  {
    ...base,
    bindings: ['project', 'client'].map((kind) => ({
      kind,
      scopeId: kind,
      name: kind,
      origin: 'unknown',
      locked: false,
    })),
  },
] as Snapshot[];
it('01/02 按场计数后分页', () => {
  const page = inbox(items, { filter: 'all', limit: 2, offset: 2 });
  expect(page.counts).toMatchObject({
    all: 5,
    analysis_attention: 2,
    missing_project: 4,
    no_project_candidate: 3,
    pending: 1,
    complete: 1,
    conflict: 0,
  });
  expect(page.items[1].pending.project).toBe(2);
});
it('多项目不能暗选，变动使版本失效', () => {
  const row = { ...items[4], bindings: [...items[4].bindings, { ...items[4].bindings[0], scopeId: 'other' }] };
  expect(inbox([row], { filter: 'conflict', limit: 1, offset: 0 }).items[0].project).toBeNull();
  expect(reviewOf(row).reviewVersion).not.toBe(reviewOf(items[4]).reviewVersion);
  expect(reviewOf(row).allowedActions).not.toContainEqual({ kind: 'project', action: 'assign' });
});
