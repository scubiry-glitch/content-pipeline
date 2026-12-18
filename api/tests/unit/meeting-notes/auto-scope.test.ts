import { expect, it } from 'vitest';
import { planTags } from '../../../src/modules/meeting-notes/scope/autoScope.js';
import { developSubjects } from '../../../src/modules/meeting-notes/scope/subjectGrowth.js';
const m = (id: string, title = '星港项目', text = '合作方：青屿社、远山集团') => ({
  id,
  title,
  text,
  names: [],
  date: null,
});
it('有独立证据才新建，回标首场，项目唯一，相关方可多选', () => {
  const copies = [m('a'), m('b')];
  expect(planTags(copies, developSubjects('w', copies, []), [])).toEqual([]);
  const ms = [copies[0], { ...copies[1], text: copies[1].text + '。今天确认了验收结果。' }];
  expect(planTags([ms[0], ms[0]], [], [])).toEqual([]);
  const tags = planTags(ms, developSubjects('w', ms, []), []);
  expect(tags).toHaveLength(3);
  expect(tags.map((t) => t.name).sort()).toEqual(['星港项目', '青屿社', '远山集团'].sort());
  expect(tags.every((t) => t.meetings.join() === 'a,b')).toBe(true);
});
it('单次明确命中已有项目可生效，歧义、否定、已归档和同名均不自动选', () => {
  const s = { id: 'p', kind: 'project' as const, name: '星港项目', status: 'active' };
  const ms = [m('a'), m('b', '星港项目', '项目：海湾项目'), m('c', '仅提及星港项目')];
  expect(planTags(ms, [], [s])).toMatchObject([{ id: 'p', meetings: ['a'] }]);
  expect(planTags(ms, [], [s, { ...s, id: 'z' }])).toEqual([]);
  expect(planTags(ms, [], [{ ...s, status: 'archived' }])).toEqual([]);
});

it('导入纪要识别日期前缀、文件名、既有项目抬头，正文提及和近似名称不算项目', () => {
  const s = { id: 'p', kind: 'project' as const, name: '海岛配送', status: 'active' };
  const rows = [
    '20261215_海岛配送-沟通纪要.md',
    '2026-12-15【海岛配送】复盘',
    '海岛配送周会.txt',
    '海岛配送站-纪要.md',
    '其他事项',
    '海岛配送与码头运营周会',
    '海岛配送-仅提及',
    '海岛配送-码头运营-纪要.md',
  ].map((title, i) => m(String(i), title, '曾经提及海岛配送'));
  expect(planTags(rows, [], [s, { ...s, id: 'other', name: '码头运营' }])).toEqual([
    { id: 'p', kind: 'project', name: s.name, meetings: ['0', '1', '2'] },
  ]);
  expect(planTags([rows[0]], [], [s, { ...s, id: 'other' }])).toEqual([]);
  expect(planTags([m('a', rows[0].title, '项目：其他项目')], [], [s])).toEqual([]);
});
it('两场独立带日期的明确项目标题可冷启动，不把日期或文件扩展名写进项目名', () => {
  const ms = [m('1', '20261215_青山项目周会.md', ''), m('2', '2026-12-16_青山项目-逐字稿.txt', '')];
  expect(planTags(ms, [], [])).toEqual([{ name: '青山项目', kind: 'project', meetings: ['1', '2'] }]);
});

it('复用跨日反复出现且含项目名的唯一抬头，不让同日副本、项目冲突或普通提及自证', () => {
  const s = { id: 'p', kind: 'project' as const, name: '配送', status: 'active' };
  const meetings = [
    '海岛配送方案会',
    '海岛配送验收',
    '海岛配送周会',
    '海岛配送月报',
    '讨论海岛配送',
    '云端配送周会',
    '海岛配送-不涉及此项目',
  ].map((t, i) => ({ ...m('m' + i, '2026120' + (i + 1) + '_' + t + '.md', ''), date: '2026-12-0' + (i + 1) }));
  const bindings = [
    { meetingId: 'm0', scopeId: 'p' },
    { meetingId: 'm1', scopeId: 'p' },
  ];
  const plan = (input = meetings, history = bindings) => planTags(input, [], [s], history);
  expect(plan()).toEqual([{ kind: 'project', id: 'p', name: '配送', meetings: ['m2', 'm3'] }]);
  expect(plan(meetings, [bindings[0], bindings[0]])).toEqual([]);
  expect(plan(meetings, [...bindings, { meetingId: 'm1', scopeId: 'q' }])).toEqual([]);
  expect(plan(meetings.map((m, i) => (i === 1 ? { ...m, date: meetings[0].date } : m)))).toEqual([]);
  expect(plan(meetings.map((m, i) => (i === 1 ? { ...m, date: '2026-12-25' } : m)))).toEqual([]);
  expect(plan(meetings.map((m, i) => (i === 1 ? { ...m, title: '20261202_海岛配送方案会.md' } : m)))).toEqual([]);
});

it('否定仅约束所在分句，不抹掉独立标题中的项目', () => {
  const s = { id: 'p', kind: 'project' as const, name: '星港项目', status: 'active' };
  const ms = [m('a', '星港项目 周会。仅提及样板项目'), m('b', '不涉及星港项目。其他议题')];
  expect(planTags(ms, [], [s])).toMatchObject([{ id: 'p', meetings: ['a'] }]);
});

it('多个独立议程以唯一项目名开头且正文印证才补打，标题提及和单议程不足', () => {
  const s = { id: 'p', kind: 'project' as const, name: '物流', status: 'active' };
  const base = m('m', '周例会', '物流已确认时间。物流另行核对费用。');
  const agenda = ['物流 定价', '物流 对账', '预算审核'];
  const run = (titles = agenda, meeting = base, scopes = [s]) =>
    planTags([meeting], [], scopes, [], new Map([['m', titles]]));
  expect(run()).toMatchObject([{ id: 'p', meetings: ['m'] }]);
  expect(run(['物流 定价', '物流 定价', '预算审核'])).toEqual([]);
  expect(run(agenda, { ...base, text: '例如物流。仅提及物流。' })).toEqual([]);
  expect(run(agenda, { ...base, title: '本次不涉及物流' })).toEqual([]);
  expect(run(agenda, base, [{ ...s, status: 'archived' }])).toEqual([]);
  expect(
    run([...agenda, '仓库 定价', '仓库 预算'], { ...base, title: '物流 仓库协调' }, [
      s,
      { ...s, name: '仓库', id: 'q' },
    ]),
  ).toEqual([]);
  expect(run(agenda, base, [])).toEqual([]);
});

it('复合项目名按完整分词边界命中，截断词和议程编号副本不能自证', () => {
  const s = { id: 'p', kind: 'project' as const, name: '海岛配送', status: 'active' };
  const input = m('m', '临时例会', '海岛配送已经完成。海岛配送需要复盘。');
  const run = (titles: string[], name = s.name) =>
    planTags([input], [], [{ ...s, name }], [], new Map([['m', titles]]));
  expect(run(['海岛配送 定价', '海岛配送 路线'])).toHaveLength(1);
  expect(run(['海岛配送 定价', '海岛配送 路线'], '海岛配')).toEqual([]);
  expect(run(['海岛配送 定价1', '海岛配送 定价2'])).toEqual([]);
});

it('描述列出的唯一对象需在标题和正文独立出现，不能仅复述标题或命中泛词', () => {
  const scope = {
    id: 'p',
    name: '星港',
    kind: 'project' as const,
    status: 'active',
    description: '港务（海岛运费、船舶调度、项目管理等）',
  };
  const rows = [
    m('a', '船舶调度周会', '本周船舶调度增加一班。'),
    m('b', '海岛运费周会', '海岛运费周会'),
    m('c', '海岛运费周会', '不涉及海岛运费。'),
    m('d', '项目管理周会', '项目管理有进展。'),
    m('e', '海岛运费周会', '尚待确认。'),
    m('g', '船舶调度', '本周船舶调度增加一班。'),
    m('h', '船舶调度', '# 标题：船舶调度'),
    m('f', '海岛运费周会', '项目：其他项目。海岛运费有调整。'),
  ];
  expect(planTags(rows, [], [scope])).toMatchObject([{ id: 'p', meetings: ['a', 'g'] }]);
  expect(planTags(rows, [], [scope, { ...scope, id: 'q', name: '东港' }])).toEqual([]);
  expect(planTags(rows, [], [{ ...scope, status: 'archived' }])).toEqual([]);
});

it.each([
  ['首场。<!-- 合作方：青屿社 -->', '次场。<!-- 合作方：青屿社'],
  ['合作方：青屿社。<!--版本一-->', '合作方：青屿社。<!--版本二-->'],
  ['合作方：<!--附注-->青屿社。首场', '合作方：青屿社。次场'],
])('隐藏字段、隐藏差异或拼接不能补出独立来源 %s', (a, b) => {
  const docs = [m('a', '启动', a), m('b', '跟进', b)];
  expect(planTags(docs, developSubjects('w', docs, []), [])).toEqual([]);
});
