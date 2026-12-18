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
it('后续短语频率变化不会抢走已有来源或替换旧线身份', () => {
  const pair = [q('1', '海岛配送，仓储管理'), q('2', '海岛配送')];
  const before = discoverLines(pair)[0];
  const after = discoverLines([...pair, q('3', '仓储管理'), q('4', '仓储管理')]);
  expect(after.find((l) => l.key === before.key)?.members.map((m) => m.node.id)).toEqual(['1', '2']);
});

it('含时间条件的收付表述只能接续同项目已成立的账期问题，单提付款或费率不够', () => {
  const text = ['付款周期七天', '讨论到账日期', '签收后三天内收到款项', '反对提前支付', '付款手续费', '是否支付'];
  const nodes = text.map((s, i) => q(String(i + 1), s, undefined, 'project'));
  const result = discoverLines([...nodes, q('7', '能否延后付款', undefined, 'other')]);
  expect(result).toHaveLength(1);
  expect(result[0].members.map((m) => m.node.id)).toEqual(['1', '2', '3', '4']);
  expect(discoverLines(nodes.slice(2))).toEqual([]);
});

it('从跨会复现的议程对象接续行动，仅沿明确关系补证据', () => {
  const a = {
    ...q('1', '费用由哪一方承担', 'm1', 'p'),
    kind: 'meeting_signal' as const,
    signalType: 'decision' as const,
    scopeIds: [],
    agenda: '退款流程',
  };
  const b = { ...q('2', '排查退款异常', 'm2', 'p'), agenda: '退款审核' };
  const c = { ...q('3', '准备明细报表', 'm1', 'p'), decision: '1' };
  const d = { ...q('4', '准备明细报表', 'm1', 'other'), decision: '1' };
  const line = discoverLines([a, b, c, d])[0];
  expect(line.label).toContain('退款');
  expect(line.members.map((m) => m.node.id).sort()).toEqual(['1', '2', '3']);
});
it('套话和共同项目不能建线，含糊的多个议程不广播归属', () => {
  expect(discoverLines([q('1', '前提是有足够预算'), q('2', '前提是有合适人选')])).toHaveLength(0);
  expect(discoverLines([q('1', '最可能错在成本'), q('2', '最可能错在交期')])).toHaveLength(0);
});
it('议程对象与属性在续会上换序仍可匹配，多个决策目标时不传播', () => {
  const a = q('1', '物流如何核算损耗', 'm1', 'p');
  const b = q('2', '损耗纳入物流报价', 'm2', 'p');
  expect(discoverLines([a, b])).toHaveLength(1);
});

it('不同目标只共享议程，不把开票问题挂到退款决策', () => {
  const a = {
    ...q('1', '议题：售后退款', 'm1', 'p'),
    kind: 'meeting_signal' as const,
    signalType: 'decision' as const,
    scopeIds: [],
    agenda: '售后退款',
  };
  const b = { ...a, id: '2', meetingId: 'm2' };
  const x = { ...q('3', '开票渠道如何选择', 'm1', 'p'), agenda: '售后退款' };
  expect(discoverLines([a, b, x])[0].members.map((m) => m.node.id)).toEqual(['1', '2']);
});

it('同议程已归线决策的账期可补接方案比较，排除冲突、单独期限和跨议程', () => {
  const d = {
    ...q('1', '结算周期按T+7执行', 'm', 'p'),
    kind: 'meeting_signal' as const,
    signalType: 'decision' as const,
    scopeIds: [],
    agendaId: 'a',
  };
  const anchor = q('2', '讨论结算周期', 'n', 'p');
  const follow = { ...q('3', '对比T+3与T+7的利弊', 'm', 'p'), agendaId: 'a' };
  const rows = [
    d,
    anchor,
    follow,
    { ...follow, id: '4', agendaId: 'b' },
    { ...follow, id: '5', title: '开票T+7' },
    { ...follow, id: '6', projectConflict: true },
    { ...follow, id: '7', decision: 'other' },
  ];
  expect(discoverLines(rows)[0].members.map((m) => m.node.id)).toEqual(['1', '2', '3']);
  expect(
    discoverLines([...rows, { ...d, id: '8', title: '交付期限为T+7' }, q('9', '讨论交付期限', 'n', 'p')])
      .flatMap((l) => l.members)
      .some((m) => m.node.id === '3'),
  ).toBe(false);
});
it('退款议程下的全款退和部分退可回接，开票不回接', () => {
  const a = { ...q('1', '退款流程待定', 'm', 'p'), agenda: '退款流程' };
  const b = { ...q('2', '退款如何处理', 'n', 'p'), agenda: '退款审核' };
  const c = { ...q('3', '全款退还是部分退', 'm', 'p'), agenda: '退款与开票' };
  expect(
    discoverLines([a, b, c, { ...c, id: '4', title: '全款开票吗' }])[0].members.map((m) => m.node.id),
  ).toEqual(['1', '2', '3']);
});

it('无项目和共同主体时，零散动作、技术词与模板短语不足以自动成线', () => {
  const signal = (id: string, title: string) => ({
    ...q(id, title),
    kind: 'meeting_signal' as const,
    signalType: 'decision' as const,
    scopeIds: [],
  });
  for (const phrase of ['按期发给对方', '优化当前阶段', 'HTML', 'Gateway', '原始数据', '跑通流程', '交付节奏']) {
    expect(discoverLines([signal('1', phrase + '，优化交互'), signal('2', phrase + '，准备验收')])).toEqual([]);
  }
  const a = signal('1', '议题：海岛配送');
  const b = signal('2', '议题：海岛配送');
  expect(discoverLines([a, b, signal('3', '内部提起海岛配送供参考')])[0].members.map((x) => x.node.id)).toEqual([
    '1',
    '2',
  ]);
  expect(discoverLines([signal('1', '评估城际运输成本'), signal('2', '评估城际运输成本')])).toHaveLength(1);
  expect(
    discoverLines([
      { ...a, title: '结算周期核对', subjects: ['甲'] },
      { ...b, title: '结算周期核对', subjects: ['乙'] },
    ]),
  ).toEqual([]);
});
it('只靠无背景的同词不能跨会议接入，明确决策边和同主体的业务对象能保留', () => {
  const a = {
    ...q('1', '核算设备折旧'),
    kind: 'meeting_signal' as const,
    signalType: 'decision' as const,
    subjects: ['甲公司'],
    scopeIds: [],
  };
  const b = { ...a, id: '2', meetingId: '2', title: '设备折旧如何处理' };
  const c = { ...q('3', '整理清单', '1'), decision: '1' };
  expect(discoverLines([a, b, c])[0].members.map((m) => m.node.id)).toEqual(['1', '2', '3']);
  const conflict = { ...q('4', '逾期回款', '4', 'p'), projectConflict: true };
  expect(
    discoverLines([q('1', '付款周期七天', '1', 'p'), q('2', '到账日期', '2', 'p'), conflict])[0].members,
  ).toHaveLength(2);
});

it('跨会议程主词与独立对象共同复现才补线，单一议程、跨域和泛词不足', () => {
  const sample = (m: string, term: string, title: string, other = term) => [
    {
      ...q(m + 'a', title, m),
      kind: 'meeting_signal' as const,
      signalType: 'decision' as const,
      scopeIds: [],
      agenda: term + '定价',
    },
    { ...q(m + 'b', m === '1' ? '首次安排' : '后续安排', m), agenda: other + '渠道' },
  ];
  const a = sample('1', '物流', '城市月报用于对比');
  const b = sample('2', '物流', '核对城市月报样本');
  const c = sample('3', '仓储', '准备城市月报材料');
  const line = discoverLines([...a, ...b, ...c]).find((l) => l.label.includes('城市月报'));
  expect(line?.members.map((m) => m.node.id).sort()).toEqual(['1a', '2a']);
  expect(discoverLines([...a, ...sample('2', '物流', '核对城市月报样本', '仓储')])).toHaveLength(0);
  expect(discoverLines([a[0], a[0], ...b])).toHaveLength(0);
  expect(
    discoverLines([...sample('1', '物流', '当前阶段冻结'), ...sample('2', '物流', '明确当前阶段目标')]),
  ).toHaveLength(0);
  expect(discoverLines([...a, ...b.map((n) => ({ ...n, projectConflict: true }))])).toHaveLength(0);
});

it('标题末尾不能截断重复的议程主词，泛词和分票议程不能作佐证', () => {
  const pair = (m: string, term: string) => [
    {
      ...q(m + 'a', m === '1' ? '先推上线后评测' : '研究上线后评测是否重做', m),
      kind: 'meeting_signal' as const,
      signalType: 'decision' as const,
      scopeIds: [],
      agenda: term + '对象',
    },
    { ...q(m + 'b', m, m), agenda: term + '流程' },
  ];
  expect(discoverLines([...pair('1', '评测'), ...pair('2', '评测')]).map((l) => l.label)).toEqual(['上线后评测']);
  expect(discoverLines([...pair('1', '项目'), ...pair('2', '项目')])).toHaveLength(0);
});

it('新会议让短词变成高频词时，保留早期归属且不再仅凭高频词吸收新证据', () => {
  const nodes = ['退款', '退款', '退款', '退款'].map((title, i) => ({
    ...q(String(i + 1), title, undefined, 'p'),
    agenda: '退款',
  }));
  const first = discoverLines(nodes.slice(0, 3));
  expect(first).toHaveLength(1);
  const replay = discoverLines([...nodes].reverse());
  expect(replay).toEqual(first);
  expect(discoverLines(nodes.slice(2))).toHaveLength(1);
  expect(discoverLines(nodes.slice(3))).toEqual([]);
});

it('后来的议程首次引入另一短词，不应倒改原先的唯一归属', () => {
  const a = { ...q('1', '物流与退款', '1', 'p'), agenda: '结算' };
  const b = { ...q('2', '物流', '2', 'p'), agenda: '物流' };
  const c = { ...q('3', '退款', '3', 'p'), agenda: '退款' };
  const before = discoverLines([a, b]);
  expect(before).toHaveLength(1);
  expect(discoverLines([a, b, c])).toEqual(before);
});

it('通用议程词不能成为项目主线，明确决策边不被后来同词抢走', () => {
  for (const term of ['信息', '内容', '体验', '人员', '整理', '基础']) {
    expect(discoverLines(['1', '2'].map((id) => ({ ...q(id, term, id, 'p'), agenda: term })))).toEqual([]);
  }
  const d = {
    ...q('1', '议题：设备折旧', '1', 'p'),
    kind: 'meeting_signal' as const,
    signalType: 'decision' as const,
    scopeIds: [],
  };
  const link = { ...q('2', '整理凭证清单', '1', 'p'), decision: '1' };
  const base = [d, link, q('3', '议题：设备折旧', '3', 'p')];
  expect(discoverLines([...base, q('4', '整理凭证清单', '4', 'p')])).toEqual(discoverLines(base));
});

it('主体的短名称不能单独作项目议题', () => {
  const nodes = ['1', '2'].map((id) => ({ ...q(id, '远山', id, 'p'), subjects: ['远山集团'], agenda: '远山' }));
  expect(discoverLines(nodes)).toEqual([]);
});

it('同日逐场写入和迟到补录都按入库顺序归线，显示仍使用会议日期', () => {
  const rows = ['1', '2', '3', '4'].map((id, i) => ({
    ...q(id, '退款', id, 'p'),
    agenda: '退款',
    at: '2026-06-01',
    ingestedAt: '2026-06-02T10:00:00.00000' + i + 'Z',
  }));
  const early = discoverLines(rows.slice(0, 3));
  expect(early[0].members).toHaveLength(3);
  expect(discoverLines(rows)).toEqual(early);
  const late = { ...rows[3], at: '2026-01-01' };
  expect(discoverLines([late, ...rows.slice(0, 3)].reverse())).toEqual(early);
  expect(discoverLines([rows[0], rows[1], late])[0].members.map((m) => m.node.at)).toContain('2026-01-01');
  expect(discoverLines([rows[0]])).toEqual([]);
});
it('没有入库时间也按会议区分同一天的独立来源', () => {
  const rows = ['1', '2', '3', '4'].map((id) => ({ ...q(id, '分账', id, 'p'), agenda: '分账', at: '2026-06-01' }));
  expect(discoverLines(rows)).toEqual(discoverLines(rows.slice(0, 3)));
});

it('补识别的背景主体保留唯一跨会同题归属，正文点名其他主体或多个目标时不推断', () => {
  const a = { ...q('1', '核算设备折旧'), subjects: ['甲方机构'] };
  const b = { ...q('2', '设备折旧如何调整'), subjects: ['甲方机构', '乙方机构'] };
  const c = { ...q('3', '评审设备折旧'), subjects: ['乙方机构'] };
  expect(discoverLines([a, b])[0]?.key).toBe(discoverLines([a, { ...b, subjects: a.subjects }])[0].key);
  expect(discoverLines([a, b, c])).toEqual([]);
  expect(discoverLines([a, { ...b, title: '乙方机构设备折旧如何调整' }])).toEqual([]);
});

it('评估报告与估值报告需同项目、共同主体、同场独立估值线索，排除其他类型的评估', () => {
  const a = { ...q('1', '银行评估报告如何适配', '1', 'p'), subjects: ['海岛银行'] };
  const b = { ...q('2', '估值报告需要复核', '2', 'p'), subjects: ['海岛银行'] };
  const clue = { ...q('3', '房产估值模型校验', '1', 'p'), subjects: ['海岛银行'] };
  expect(discoverLines([a, b])).toEqual([]);
  const result = discoverLines([a, b, clue]);
  expect(result.map((l) => l.label)).toEqual(['估值报告']);
  expect(result[0].members.map((m) => m.node.id)).toEqual(['1', '2']);
  for (const wrong of [
    { ...a, title: '风险评估报告如何适配' },
    { ...a, project: 'other' },
    { ...a, subjects: ['远山银行'] },
    { ...a, projectConflict: true },
  ]) {
    expect(discoverLines([wrong, b, clue])).toEqual([]);
  }
  expect(discoverLines([a, b, { ...clue, meetingId: '2' }])).toEqual([]);
  expect(discoverLines([a, b, { ...clue, subjects: ['其他机构'] }])).toEqual([]);
  expect(discoverLines([a, b, { ...clue, title: '本次不涉及房产估值' }])).toEqual([]);
  expect(discoverLines([a, b, clue].map((n) => ({ ...n, project: 'pending:p' })))).toEqual([]);
});

it('G8 同一项目同场的多份事实必须等到独立会议出现，保留所有原始成员和顺序', () => {
  const title = '议题：东桥竣工测量复验';
  const first = [q('1', title, 'a', 'p'), q('2', title, 'a', 'p')];
  expect(discoverLines(first)).toEqual([]);
  const lines = discoverLines([...first, q('3', title, 'b', 'p'), q('4', title, 'c', 'p')]);
  expect(lines).toHaveLength(1);
  expect(lines[0].members.map(m => m.node.id)).toEqual(['1', '2', '3', '4']);
});
