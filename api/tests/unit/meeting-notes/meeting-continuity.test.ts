import { expect, it, vi } from 'vitest';
import { replayTasks } from '../../../scripts/knowledge/meeting-continuity.js';
import { encodeLocal } from '../../../scripts/knowledge/localEncoder.js';
import type {
  BusinessMeeting,
  BusinessScope,
} from '../../../src/modules/meeting-notes/scope/businessScope.js';
vi.mock('../../../scripts/knowledge/localEncoder.js', () => ({
  encodeLocal: vi.fn(async () => [[[1, 0]], [[0, 1]]]),
}));
const doc: BusinessMeeting = {
  id: 't',
  when: '03',
  text: '南港计划码头验收',
  title: '南港计划进度',
  goals: ['南港计划验收'],
  nodes: [{ key: 'd', kind: 'mn.decision', text: '南港计划确认码头验收' }],
  links: new Set(),
};
const scopes: BusinessScope[] = [
  { id: 'p', kind: 'project', status: 'active', name: '南港计划', aliases: ['港区工程'] },
  { id: 'q', kind: 'project', status: 'active', name: '西港计划' },
];
const corpus = [
  {
    id: 't',
    when: '03',
    fingerprint: 'one',
    workspace: 'w',
    parts: [
      [1, 0],
      [1, 0],
    ],
  },
  {
    id: 'foreign',
    workspace: 'other',
    when: '02',
    fingerprint: 'two',
    parts: [
      [0, 1],
      [0, 1],
    ],
  },
];
const action = { meeting: 't', scope: 'q', reason: 'execution' };
const run = (base: (typeof action)[], denied = new Set<string>()) =>
  replayTasks('local', 'w', [doc, { ...doc, id: 'foreign' }], scopes, denied, [], corpus, base, []);
it('独立对照保留已有项目选择，冷启动用本场证据核验语义候选', async () => {
  const r = await run([action]);
  expect(encodeLocal).toHaveBeenCalledWith('local', [
    expect.stringContaining('港区工程'),
    expect.stringContaining('西港计划'),
  ]);
  expect(r.arrival.choices).toEqual([action]);
  expect(r.cold.choices).toEqual([expect.objectContaining({ meeting: 't', scope: 'p' })]);
  expect([...r.arrival.ranks.keys()]).toEqual(['t']);
});
it('叠加旧方案时仍过滤人工排除和非本工作区的输出', async () => {
  const r = await run([action, { ...action, meeting: 'foreign' }], new Set(['t:q', 't:p']));
  expect(r.arrival.choices).toEqual([]);
  expect(r.cold.choices).toEqual([]);
});
