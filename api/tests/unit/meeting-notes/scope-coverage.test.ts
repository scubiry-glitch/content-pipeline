import { it, expect } from 'vitest';
import { planTags } from '../../../src/modules/meeting-notes/scope/autoScope.js';
import { scopeCoverage } from '../../../scripts/knowledge/meeting-history.js';
const m = (id: string, title: string, text: string) => ({ id, title, text, date: null, names: [] });
const scope = {
  kind: 'project' as const,
  name: '航运',
  description: '港口装卸标准、航线规划',
  status: 'active',
  id: 'p',
};
it('覆盖按会议去重，未绑定候选不计，至少 95% 才达标', () => {
  const ids = Array.from({ length: 10 }, (_, i) => String(i));
  expect(scopeCoverage(ids, [ids.slice(1), ids.slice(1)])).toEqual({
    total: 10,
    covered: 9,
    missing: 1,
    passed: false,
  });
  expect(scopeCoverage(ids, [ids]).passed).toBe(true);
  const all = Array.from({ length: 100 }, (_, i) => String(i));
  expect(scopeCoverage(all, [all.slice(5)]).passed).toBe(true);
  expect(scopeCoverage(all, [all.slice(6)]).passed).toBe(false);
  expect(scopeCoverage([], []).passed).toBe(false);
});
it('项目描述中的具体业务对象需要标题及正文多句佐证，跨项目竞争不选择', () => {
  const a = m('a', '港口装卸复盘', '港口装卸已开始。港口装卸明天验收。港口装卸还要增员。');
  expect(planTags([a], [], [scope])).toMatchObject([{ id: 'p' }]);
  expect(planTags([a], [], [scope, { ...scope, id: 'q', name: '运输' }])).toEqual([]);
  expect(planTags([{ ...a, text: '不涉及港口装卸。' + a.text }], [], [scope])).toEqual([]);
  expect(planTags([{ ...a, text: '港口装卸计划。'.repeat(8) }], [], [scope])).toEqual([]);
});
it('跨会议识别有直接交互的机构，单次提及、否定和重复不建组', () => {
  const a = m('a', '评审', '需要对接海岛研究院那边。');
  const b = m('b', '验收', '明天联系海岛研究院确认。');
  expect(planTags([a, b], [], [])).toMatchObject([{ kind: 'client', name: '海岛研究院', meetings: ['a', 'b'] }]);
  expect(planTags([a, a], [], [])).toEqual([]);
  expect(planTags([a, { ...b, text: '例如明天联系海岛研究院。' }], [], [])).toEqual([]);
});
it('多个项目候选有独立项目名时不能用子串抢占归属', () => {
  const row = {
    ...m('a', '方案评审', '远山项目参加。北方航运需要报价。北方航运提交合同。北方航运确认了账期。'),
    names: ['远山项目', '北方航运'].map((name) => ({ kind: 'project' as const, name })),
  };
  expect(planTags([row], [], [scope])).toEqual([]);
});
it('唯一相关方产品的两个完整词调换顺序，标题与正文都反复确认', () => {
  const client = { ...scope, kind: 'client' as const, description: '海岛水运合作', name: '远山物流' };
  const row = m('a', '水运海岛对接', '海岛水运签约。水运覆盖海岛。已启动海岛的水运。');
  expect(planTags([row], [], [client])).toMatchObject([{ id: 'p' }]);
  expect(planTags([row], [], [client, { ...client, id: 'q', name: '小岛物流' }])).toEqual([]);
});
it('集团简称需要自称或可核实的产品全名，不能只凭多次提及', () => {
  const group = { ...scope, kind: 'client' as const, name: '蓝海集团', description: '蓝海内部合作' };
  const row = m('a', '联合评审', '我们蓝海平台负责接入。蓝海平台交付。蓝海平台确认。');
  expect(planTags([row], [], [group])).toMatchObject([{ id: 'p' }]);
  expect(planTags([{ ...row, text: row.text.replace('我们', '') }], [], [group])).toEqual([]);
});
it('项目说明中的专用缩写和对应议程动作需要同时出现', () => {
  const p = { ...scope, description: 'XYZ调度' };
  const row = {
    ...m('a', '周例会', 'XYZ开始实施。XYZ已经交付。XYZ需要复核。子系统'),
    names: [{ name: '子系统', kind: 'project' as const }],
  };
  expect(planTags([row], [], [p], [], new Map([['a', ['运输调度']]]))).toMatchObject([{ id: 'p' }]);
  expect(planTags([row], [], [p])).toEqual([]);
});
