import { expect, it } from 'vitest';
import { intakeStudy } from '../../../scripts/knowledge/meeting-intake.js';
const run = (opts: Partial<Parameters<typeof intakeStudy>[0]> = {}) => {
  const input = ['01', '02', '03', '04', '05', '06', '07'].map((when, i) => ({
    id: String(i),
    ingestedAt: when,
    title: '周会',
    date: null,
    text: '原文' + i,
    names: [],
    family: i < 2 ? 'shared' : String(i),
  }));
  const project = { id: 'p', name: '船务', kind: 'project' as const, status: 'active', createdAt: '00' };
  return intakeStudy({
    workspace: 'w',
    input,
    catalog: [project, { ...project, id: 'c', kind: 'client', name: '造船厂', createdAt: '03' }],
    deny: new Set(),
    finished: new Map(input.slice(0, 6).map((d) => [d.id, d.ingestedAt + 'a'])),
    receipts: new Map(),
    refs: input.flatMap((m, i) =>
      [['p'], ['p'], ['c'], ['p', 'c'], ['c'], [], ['p']][i].map((scopeId) => ({
        meetingId: m.id,
        scopeId,
        kind: scopeId === 'p' ? 'project' : 'client',
        boundAt: m.ingestedAt + 'b',
      })),
    ),
    base: { first: [{ meeting: '0', scope: 'p' }], back: [] },
    ...opts,
  });
};
it('partitions only uncovered meetings, counting a dual reference once and a late directory separately', () => {
  const r = run();
  expect(r.gaps.first).toMatchObject({
    uncovered: 6,
    noTrigger: 1,
    noReference: 1,
    notCreated: 1,
    projectOnly: 1,
    clientOnly: 1,
    both: 1,
    existingTotal: 4,
    shortfall: 3,
  });
  expect(r.gaps.back).toMatchObject({
    uncovered: 7,
    noTrigger: 0,
    noReference: 1,
    notCreated: 0,
    projectOnly: 3,
    clientOnly: 2,
    both: 1,
    existingTotal: 6,
    shortfall: 1,
  });
  expect(r.reconciled.covered).toBe(1);
  expect(r.back.covered).toBe(0);
});
it('counts independent examples, using prior feedback only and the strongest available category', () => {
  expect(run().gaps.first.examples).toEqual({ none: 1, few: 2, many: 0 });
  expect(
    run({
      refs: ['0', '1', '2', '3', '4', '5'].map((meetingId) => ({
        meetingId,
        scopeId: 'p',
        kind: 'project',
        boundAt: '06',
      })),
    }).gaps.first.examples,
  ).toEqual({ none: 5, few: 0, many: 0 });
  expect(
    run({
      refs: ['0', '1', '2', '3', '4', '5'].map((meetingId) => ({
        meetingId,
        scopeId: 'p',
        kind: 'project',
        boundAt: '06',
      })),
    }).gaps.back.examples.many,
  ).toBe(6);
});
it('does not promote rejected, foreign, absent or mismatched references', () => {
  const refs = [
    { meetingId: '1', scopeId: 'p', kind: 'project' },
    { meetingId: '2', scopeId: 'bad', kind: 'project' },
    { meetingId: '3', scopeId: 'p', kind: 'client' },
    { meetingId: 'foreign', scopeId: 'p', kind: 'project' },
  ];
  const r = run({ refs, deny: new Set(['1:p']) });
  expect(r.gaps.first.noReference).toBe(5);
  expect(r.gaps.back.noReference).toBe(7);
  expect(JSON.stringify(r.gaps)).not.toContain('船务');
});
it('distinguishes a missing trigger from a missing reference, including a receipt with an empty title', () => {
  expect(run({ receipts: new Map([['6', '']]) }).gaps.first.noTrigger).toBe(0);
  expect(run({ receipts: new Map([['6', '']]) }).gaps.first.existingTotal).toBe(5);
});
