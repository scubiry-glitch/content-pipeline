import { expect, it } from 'vitest';
import { projectOrigins, discoverAtArrival } from '../../../scripts/knowledge/meeting-origins.js';
const project = {
  id: 'hidden-id',
  createdAt: '2025-01-01T00:00:00.000100Z',
  description: '',
  kind: 'project',
  status: 'active',
};
const rows = ['a', 'b', 'c', 'd', 'e'].map((id, i) => ({
  id,
  when: '2025-01-01T00:00:00.00010' + i + 'Z',
}));
const predictions = rows.slice(0, 4).map(({ id }, i) => ({
  meeting: id,
  named: i === 1 ? [project.id] : [],
  available: i > 1 ? [project.id] : [],
  repeated: i === 3 ? [project.id] : [],
  keys: ['private-key'],
}));
const refs = rows.map(({ id }) => ({ meetingId: id, kind: 'project', scopeId: project.id }));
const run = (sample = rows.map((d) => d.id), deny = new Set<string>(), labels = refs, catalog = [project]) =>
  projectOrigins(sample, rows, catalog, predictions, labels, deny, (id) => ({
    covered: Number(id === 'a' || id === 'd'),
    project: { hit: Number(id === 'a'), conflict: Number(id === 'd') },
  }));
it('separates equal-time and older projects at microsecond precision', () => {
  const r = run();
  expect(r.beforeCreation).toMatchObject({ total: 1, hit: 1, gap: 0 });
  expect(r.existing).toMatchObject({ total: 4, hit: 0, conflict: 1, gap: 3 });
  expect(r.total).toMatchObject({ total: 5, hit: 1, gap: 3, projects: 1, largestGap: 3 });
});
it('counts only uncovered records and separates direct naming from independent support', () => {
  expect(run().total.evidence).toEqual({
    missing: 1,
    unlisted: 0,
    named: 1,
    repeated: 0,
    single: 1,
    description: 0,
    empty: 0,
  });
  expect(run(['d']).total.evidence.repeated).toBe(0);
});
it('keeps excluded links, duplicates and competing references out of project attribution', () => {
  const labels = [...refs, refs[0], { ...refs[1], scopeId: 'other' }];
  expect(run(['a', 'a', 'b', 'c'], new Set(['c:' + project.id]), labels)).toMatchObject({
    total: { total: 1 },
    ambiguous: 1,
    noReference: 1,
  });
});
it('does not count missing timestamps or unavailable directory entries as cold starts', () => {
  expect(run(['a'], new Set(), refs, []).unknownTime).toMatchObject({ total: 1 });
  expect(
    run(['b'], new Set(), refs, [{ ...project, status: 'blocked', createdAt: '' }]).unknownTime.evidence
      .unlisted,
  ).toBe(1);
});
it('reports unseeded projects separately from those with a description', () => {
  const unseen = [{ ...refs[0], meetingId: 'b', scopeId: 'other' }];
  const catalog = [{ ...project, id: 'other' }];
  expect(run(['b'], new Set(), unseen, catalog).existing.evidence.empty).toBe(1);
  expect(
    run(['b'], new Set(), unseen, [{ ...catalog[0], description: 'private' }]).existing.evidence.description,
  ).toBe(1);
});
it('returns only anonymous statistics and keeps the no-reference denominator', () => {
  const result = run(['a', 'd', 'e'], new Set(), [refs[0], refs[3]]);
  expect(result.noReference).toBe(1);
  expect(result.gapWithoutReference).toBe(1);
  expect(JSON.stringify(result)).not.toMatch(/hidden-id|private-key|2025-/);
});

const name = '蓝天升级工程';
const birth = { id: 'id', name, kind: 'project' as const, status: 'active', createdAt: '2' };
const meetings = ['1', '2', '3'].map((id) => ({
  id,
  when: id,
  title: name + '周会',
  text: id + name + '本周验收。',
  links: new Set<string>(),
  goals: [],
  nodes: [{ key: id, kind: 'mn.commitment', actor: 'p', text: name + '周四验收' }],
}));
const claim = { workspaceId: 'w', meetingId: '1', name, kind: 'project' as const, sourceId: 'source' };
const history = meetings.map((t) => ({ meetingId: t.id, scopeId: 'id', kind: 'project' }));
const replay = (input = meetings, claims = [claim], reserved: string[] = [], deny = new Set<string>()) =>
  discoverAtArrival('w', input, [birth], claims, reserved, history, deny);
it('discovers a project before its directory entry is available and stops once registered', () => {
  expect(replay()).toMatchObject({ proposed: 1, matched: 1, cold: 2, coldMatched: 1, withLocalClaim: 1 });
});
it('does not use a later claim, another workspace, a protected name or a copy as confirmation', () => {
  expect(replay(meetings, [{ ...claim, meetingId: '3' }]).proposed).toBe(0);
  expect(replay(meetings, [{ ...claim, workspaceId: 'other' }]).proposed).toBe(0);
  expect(replay(meetings, [claim], [name]).proposed).toBe(0);
  expect(replay(meetings.map((m) => ({ ...m, family: 'same' }))).proposed).toBe(0);
});
it('reports rejected rediscoveries without counting them as matches', () => {
  expect(replay(meetings, [claim], [], new Set(['2:id']))).toMatchObject({
    cold: 1,
    coldMatched: 0,
    excluded: 1,
    matched: 0,
  });
});
