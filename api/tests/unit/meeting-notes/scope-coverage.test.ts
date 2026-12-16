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
it('项目说明与相关方说明互证，正文独立重复项目名，不能把相关方所有会议都挂项目', () => {
  const client = { ...scope, id: 'c', kind: 'client' as const, name: '东港', description: '航运调度评审' };
  const project = { ...scope, description: '东港、南岛' };
  const row = m('a', '东港调度评审', '航运路线已更新。明天开始航运测试。');
  expect(planTags([row], [], [project, client]).filter((t) => t.kind === 'project')).toMatchObject([{ id: 'p' }]);
  for (const text of ['东港确认。东港收到。东港同意。', row.text + '不涉及航运。', row.text + '东港不参与。'])
    expect(planTags([{ ...row, text }], [], [project, client]).filter((t) => t.kind === 'project')).toEqual([]);
});
it('列举的完整业务对象在标题中分开表述，正文两部分需分别多次佐证', () => {
  const p = { ...scope, description: '港口装卸、远洋调度' };
  const row = m('a', '港口如何安排装卸', '港口排班。港口开放。港口有雨。装卸进度正常。装卸需增员。每天装卸。');
  expect(planTags([row], [], [p])).toMatchObject([{ id: 'p' }]);
  expect(planTags([{ ...row, text: row.text.split('装卸')[0] }], [], [p])).toEqual([]);
});
it('报告排除某项内容仍可作为报告佐证，明确排除报告则不标', () => {
  const p = { ...scope, description: '行业报告、物流合同' };
  const row = m('a', '行业报告讨论', '行业增速。行业动态。行业前景。报告要修改。报告已发出。报告不涉及单个公司。');
  expect(planTags([row], [], [p])).toMatchObject([{ id: 'p' }]);
  expect(planTags([{ ...row, text: row.text + '不涉及行业报告。' }], [], [p])).toEqual([]);
});
it('同条议程的两项独有业务与标题和正文交叉确认，单个通用词不足', () => {
  const p = { ...scope, description: '港口/装卸/运费' };
  const row = m('a', '运费调整计划', '本次运费会调整。');
  const run = (title: string) => planTags([row], [], [p], [], new Map([['a', [title]]]));
  expect(run('运费核对与装卸安排')).toMatchObject([{ id: 'p' }]);
  expect(run('运费安排')).toEqual([]);
  expect(run('仅提及运费与装卸')).toEqual([]);
});
