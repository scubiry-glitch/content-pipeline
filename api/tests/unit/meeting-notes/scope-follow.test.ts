import { expect, it } from 'vitest';
import { compareCandidates } from '../../../src/modules/meeting-notes/scope/followImpact.js';
import { clarification } from '../../../src/modules/meeting-notes/scope/clarifications.js';
const source = { meetingId: 'source', scopeId: 'p' };
const inputs = {
  scopes: [{ id: 'p', name: '项目', names: ['项目'], kind: 'project' as const }],
  bindings: [source],
  personNames: {},
  participants: ['source', 'old', 'locked']
    .map((meetingId) => ({ meetingId, personId: meetingId === 'locked' ? 'b' : 'a' }))
    .concat([{ meetingId: 'source', personId: 'b' }]),
  lines: [],
};
it('只比较当前有效来源的边际影响，已绑定不覆盖', () => {
  const docs = ['old', 'locked', 'source'].map((id) => ({ id, title: '周会', body: '' }));
  const rows = compareCandidates(
    { ...inputs, bindings: [source, { ...source, meetingId: 'locked' }] },
    docs,
    source,
    'project',
    new Map(),
  );
  expect(rows.map((r) => [r.meetingId, r.skipped])).toEqual([
    ['old', null],
    ['locked', 'bound'],
  ]);
  expect(rows[0].without).toEqual([]);
  expect(rows[0].current[0].scopeId).toBe('p');
  expect(compareCandidates({ ...inputs, bindings: [] }, docs, source, 'project', new Map())).toEqual([]);
});
it('澄清只允许有界版本和明示来源，撤回不能偷偷改正文', () => {
  const body = {
    version: 0,
    itemKind: 'commitment',
    itemId: '11111111-1111-4111-8111-111111111111',
    boundary: '本次交付',
    note: '核对截止日',
    action: 'save',
  };
  expect(clarification.safeParse(body).success).toBe(true);
  for (const patch of [
    { boundary: '' },
    { version: -1 },
    { action: 'withdraw' },
    { handoverAt: 'tomorrow' },
    { applyAll: true },
  ])
    expect(clarification.safeParse({ ...body, ...patch }).success).toBe(false);
});
