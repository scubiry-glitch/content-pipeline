import { expect, it } from 'vitest';
import { discoverLines } from '../../../src/modules/content-library/storylines/discovery.js';
import type { RoutingCandidate } from '../../../src/modules/content-library/storylines/ruleRouting.js';
const q = (id: string, title: string, meetingId = id, project = ''): RoutingCandidate => ({
  kind: 'meeting_question',
  id,
  title,
  subjects: [],
  meetingId,
  project,
  at: '2026-01-' + id.padStart(2, '0'),
});
it('空工作区新方向跨会自动成线并回接，重复投递和单场多条不能造线', () => {
  const a = q('1', '海岛配送如何试点？'),
    b = q('2', '海岛配送路线能否扩展？');
  expect(discoverLines([a, a, { ...b, meetingId: '1' }])).toHaveLength(0);
  const lines = discoverLines([a, b]);
  expect(lines).toHaveLength(1);
  expect(lines[0].members.map((m) => m.node.id)).toEqual(['1', '2']);
  const resumed = discoverLines([b, { ...q('3', '评审海岛配送的进度'), at: '2026-09-01' }, a, b]);
  expect(resumed[0].key).toEqual(lines[0].key);
  expect(resumed[0].members).toHaveLength(3);
});
it('相同词跨不同项目不混合，同项目不同问题保持独立，通用短语无效', () => {
  const nodes = ['a', 'b'].flatMap((p, i) => [
    q(String(i + 1), '议题：账单复核。', undefined, p),
    q(String(i + 3), '议题：账单复核。', undefined, p),
  ]);
  expect(discoverLines(nodes)).toHaveLength(2);
  expect(discoverLines([q('1', '下次会议继续讨论'), q('2', '下次会议继续讨论')])).toEqual([]);
  expect(discoverLines([q('1', '设备采购如何启动'), q('2', '付款周期如何启动')])).toEqual([]);
});
it('机器提取的议题不借用同一主体名称或已否决来源凑数', () => {
  const nodes = [q('1', '远山集团：暂无进展'), q('2', '远山集团：暂时搁置')].map((n) => ({
    ...n,
    subjects: ['远山集团'],
  }));
  expect(discoverLines(nodes)).toEqual([]);
});
it('后续短语频率变化不会抢走已有来源或替换旧线身份',()=>{
 const pair=[q('1','海岛配送，仓储管理'),q('2','海岛配送')];
 const before=discoverLines(pair)[0];
 const after=discoverLines([...pair,q('3','仓储管理'),q('4','仓储管理')]);
 expect(after.find(l=>l.key===before.key)?.members.map(m=>m.node.id)).toEqual(['1','2']);
});
