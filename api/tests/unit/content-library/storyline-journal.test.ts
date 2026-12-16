import { it, expect } from 'vitest';
import { advanceDiscovery } from '../../../src/modules/content-library/storylines/growthJournal.js';
import type { Evidence } from '../../../src/modules/content-library/storylines/aggregation.js';
const row = (id: string, day: string): Evidence => ({
  kind: 'meeting_question',
  id,
  meetingId: id,
  at: day,
  ingestedAt: day,
  subjects: [],
  project: 'p',
  agenda: '退款',
  title: '退款',
});
it('恢复时原入库时间不能抢走既有位置，重复投递无变更，撤回和冲突优先', () => {
  const a = row('a', '02'),
    b = row('b', '03'),
    c = row('c', '04'),
    late = row('late', '01');
  const first = advanceDiscovery([c, a, b]);
  const next = advanceDiscovery([late, c, b, a], first.state);
  expect(next.lines[0].members.map((m) => m.node.id)).toEqual(['a', 'b', 'c']);
  expect(next.lines[0].key).toEqual(first.lines[0].key);
  expect(advanceDiscovery([a, b, c, late], next.state).changes).toHaveLength(0);
  const withdrawn = advanceDiscovery([a, { ...b, projectConflict: true }], next.state);
  expect(withdrawn.lines).toEqual([]);
  expect(withdrawn.changes.some((x) => !x.active)).toBe(true);
  expect(JSON.stringify(next.changes)).not.toContain('退款');
});

it('阶段编号本身不能生成议题，带具体对象的标题仍可归线', () => {
  const run = (title: string) =>
    advanceDiscovery(['a', 'b'].map((id) => ({ ...row(id, id), project: undefined, subjects: ['组织甲'], title })))
      .lines;
  expect(run('二期三期')).toEqual([]);
  expect(run('第一阶段第二阶段')).toEqual([]);
  expect(run('二期仓库盘点')).toHaveLength(1);
});
