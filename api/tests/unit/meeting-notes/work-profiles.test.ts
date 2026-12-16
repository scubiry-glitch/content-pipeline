import { describe, it, expect } from 'vitest';
import { planWork, workEvidence } from '../../../src/modules/meeting-notes/scope/workProfiles.js';
import type {
  BusinessMeeting,
  BusinessScope,
} from '../../../src/modules/meeting-notes/scope/businessScope.js';
import type { TypedMeetingSubject } from '../../../src/modules/content-library/index.js';

const name = '星野工坊',
  item = '防水样机';
const doc = (id: string, object = item): BusinessMeeting => ({
  id,
  family: id,
  when: id,
  title: '进度会',
  text: id + name + '负责交付' + object + '。',
  goals: ['检查' + object],
  links: new Set(),
  nodes: [{ kind: 'mn.commitment', key: 'job' + id, actor: 'person', text: '安排验收' + object }],
});
const fact = (id: string, object = item): TypedMeetingSubject => ({
  workspaceId: 'w',
  meetingId: id,
  subject: name,
  id: 'f' + id,
  subjectEntityId: 'entity',
  entityType: 'company',
  predicate: '交付',
  object,
  quote: name + '负责交付' + object,
  confidence: 0.9,
});
const a = doc('01'),
  b = doc('02'),
  c = doc('03');
const company: BusinessScope = { name, kind: 'client', id: 'org', status: 'active' };
const project: BusinessScope = { name: '远航计划', kind: 'project', id: 'proj', status: 'active' };
const run = (
  docs = [a, b],
  facts = [fact('01'), fact('02')],
  catalog: BusinessScope[] = [],
  deny = new Set<string>(),
  reserved: string[] = [],
  ranks = new Map<string, string>(),
) => planWork('w', workEvidence('w', docs, facts), catalog, deny, reserved, [], ranks, true);
describe('Stage 主体和工作对象', () => {
  it('允许承诺省略承担方，跨会议保留指向原始事实和动作的证据', () => {
    const result = run();
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({
      meeting: '02',
      kind: 'client',
      name,
      evidence: ['01', '02'],
      nodes: ['job01', 'job02'],
      facts: ['f01', 'f02'],
    });
    expect(run([b, a])).toEqual(result);
  });
  it('回标可核验前一份，首次不使用同一时刻或未来资料', () => {
    const meetings = [a, { ...b, when: a.when }];
    const evidence = workEvidence('w', meetings, [fact('01'), fact('02')]);
    expect(run(meetings).groups).toEqual([]);
    const back = planWork('w', evidence, [], new Set(), [], [], new Map(), false);
    expect(back.groups.map((r) => r.meeting)).toEqual(['01', '02']);
  });
  it('同人同公司不同任务、同场副本、重复引句本身都不形成跨会共识', () => {
    expect(run([a, doc('02', '窗帘')], [fact('01'), fact('02', '窗帘')]).groups).toEqual([]);
    expect(run([a, { ...b, family: a.family }]).groups).toEqual([]);
    expect(run([a], [fact('01'), fact('01')]).groups).toEqual([]);
  });
  it.each([
    { workspaceId: 'other' },
    { subjectEntityId: null },
    { confidence: 0.3 },
    { confidence: NaN },
    { subjectEntityId: 'other' },
    { predicate: '' },
    { object: '假对象' },
    { quote: '不存在的引句' },
    { subject: '其他公司' },
    { entityType: 'project' as const },
  ])('不使用跨区、冲突、无关或无证据的事实 %o', (change) => {
    expect(run([a, b], [fact('01'), { ...fact('02'), ...change }]).groups).toEqual([]);
  });
  it('仅提及、未选、背景和无关动作不能充当业务凭证', () => {
    for (const text of ['仅提及', '备选', '不参与', '例如']) {
      expect(run([a, { ...b, text: text + b.text }]).groups).toEqual([]);
    }
    expect(run([a, { ...b, nodes: [{ ...b.nodes[0], kind: 'mn.question' }] }]).groups).toEqual([]);
    expect(run([a, { ...b, nodes: [{ ...b.nodes[0], text: '评估其他事项' }] }]).groups).toEqual([]);
  });
  it('排除、禁用、保留名和同名项目不会被新分组绕过', () => {
    expect(run([a, b], undefined, [company], new Set(['02:org'])).links).toEqual([]);
    expect(run([a, b], undefined, [company], new Set(['01:org'])).links).toEqual([]);
    expect(run([a, b], undefined, [], undefined, [name]).groups).toEqual([]);
    for (const catalog of [
      [{ ...company, status: 'merged' }],
      [company, { ...project, name }],
      [{ ...company, entityId: 'wrong' }],
    ]) {
      const out = run([a, b], undefined, catalog);
      expect(out.links).toEqual([]);
      expect(out.groups).toEqual([]);
    }
  });
  it('注册表旧名不能指向改名后的业务分组或重复建组', () => {
    const catalog = [{ ...company, name: name + '北区' }];
    const out = run([a, b], undefined, catalog, undefined, [name]);
    expect(out.links).toEqual([]);
    expect(out.groups).toEqual([]);
  });
  it('同一业务对象反复出现可接回唯一现有机构，不能向其他项目传递', () => {
    const out = run([a, b], undefined, [company, project]);
    expect(out.links).toMatchObject([{ meeting: '02', scope: 'org' }]);
    expect(out.groups).toEqual([]);
  });
  it('同名异主体的后续资料阻止回标，不污染早期归属', () => {
    const facts = [fact('01'), fact('02'), { ...fact('03'), subjectEntityId: 'wrong' }];
    const docs = [a, b, c];
    expect(run(docs, facts).groups.map((r) => r.meeting)).toEqual(['02']);
    expect(
      planWork('w', workEvidence('w', docs, facts), [], new Set(), [], [], new Map(), false).groups,
    ).toEqual([]);
  });
  it('公司和业务对象不能独自推断项目，需独立的本场项目目标、执行节点和语义首选', () => {
    const m = {
      ...a,
      text: a.text + project.name,
      goals: [project.name + '检查' + item],
      nodes: [{ ...a.nodes[0], text: project.name + '验收' + item }],
    };
    const hit = (docs: BusinessMeeting[], catalog = [project], rank = 'proj') =>
      run(docs, [fact('01')], catalog, new Set(), [], new Map([['01', rank]])).links;
    expect(hit([m])).toMatchObject([{ meeting: '01', scope: 'proj' }]);
    expect(hit([m], [project], 'different')).toEqual([]);
    expect(hit([{ ...m, goals: a.goals }])).toEqual([]);
    expect(
      hit(
        [{ ...m, text: m.text + '同城计划', goals: [...m.goals, '同城计划'] }],
        [project, { ...project, id: 'other', name: '同城计划' }],
      ),
    ).toEqual([]);
  });
});
describe('省略机构名时的项目业务对象', () => {
  const p = { ...project, aliases: ['远航工程'] };
  const m = {
    ...a,
    title: '远航工程防水样机试产',
    text: '远航工程需要验收防水样机。',
    goals: ['检查防水样机'],
    nodes: [{ kind: 'mn.decision', key: 'decision', text: '月底验收防水样机' }],
  };
  const test = (change: Partial<BusinessMeeting> = {}, catalog = [p] as BusinessScope[], rank = p.id) =>
    run([{ ...m, ...change }], [], catalog, undefined, [], new Map([['01', rank]])).links;
  it('标题里的项目身份还需要原文、独立业务对象、目标、执行记录和语义首选支持', () => {
    expect(test()).toMatchObject([{ scope: p.id, meeting: '01', nodes: ['decision'] }]);
    for (const change of [
      { title: '远航工程项目进度' },
      { goals: ['讨论远航工程进度'] },
      { text: '远航工程会议' },
      { text: '本次不涉及远航工程防水样机' },
      { nodes: [] },
      { nodes: [{ ...m.nodes[0], kind: 'mn.question' }] },
    ])
      expect(test(change)).toEqual([]);
    expect(test({}, [p], 'other')).toEqual([]);
  });
  it('同名、其他主体全名中的简称、竞争目标和背景不能选项目', () => {
    expect(test({}, [p, { ...company, name: '远航工程' }])).toEqual([]);
    expect(test({ title: '远航工程集团防水样机试产' }, [p, { ...company, name: '远航工程集团' }])).toEqual(
      [],
    );
    expect(test({ goals: ['另一计划检查防水样机'] }, [p, { ...project, name: '另一计划', id: 'q' }])).toEqual(
      [],
    );
    expect(test({ title: '仅提及远航工程防水样机' })).toEqual([]);
  });
});
it('已知机构的两条独立引句须对应具名业务动作，重复同句不能补强短词', () => {
  const m = {
    ...doc('01', '机柜'),
    goals: ['星野工坊处理机柜'],
    text: '星野工坊负责交付机柜。星野工坊安排上门安装。',
    nodes: [{ kind: 'mn.decision', key: 'd', text: '星野工坊负责交付机柜' }],
  };
  const f = fact('01', '机柜');
  const g = { ...f, id: 'another', object: '上门安装', quote: '星野工坊安排上门安装' };
  expect(run([m], [f, g], [company]).links).toMatchObject([
    { scope: 'org', meeting: '01', facts: ['another', 'f01'] },
  ]);
  for (const alt of [
    { ...f, id: 'another' },
    { ...g, quote: '伪造证明' },
    { ...g, workspaceId: 'wrong' },
  ])
    expect(run([m], [f, alt], [company]).links).toEqual([]);
});

it('核验报告不能叠加第二个项目，不重复已有分组，不输出事实内容', async () => {
  const { mergeWork } = await import('../../../scripts/knowledge/meeting-work.js');
  const base = [
    { meeting: 'm', scope: 'proj' },
    { meeting: 'm', scope: 'org' },
  ];
  const proof = { meeting: 'm', nodes: ['commitment'], evidence: ['m'], facts: ['sensitive'] };
  const links = [
    { ...proof, scope: 'other' },
    { ...proof, scope: 'org' },
    { ...proof, scope: 'new' },
  ];
  const out = mergeWork(base, links, [
    project,
    { ...project, id: 'other' },
    company,
    { ...company, id: 'new' },
  ]);
  expect(out).toEqual([...base, { meeting: 'm', scope: 'new' }]);
});

it('动作明确交给其他项目时不采用标题，正文复制标题不能佐证项目', () => {
  const m = {
    ...a,
    title: '远航计划防水样机',
    text: '远航计划要验收防水样机。',
    goals: ['验收防水样机'],
    nodes: [{ kind: 'mn.decision', key: 'd', text: '同城计划验收防水样机' }],
  };
  const verify = (meeting: BusinessMeeting) =>
    run(
      [meeting],
      [],
      [project, { ...project, name: '同城计划', id: 'q' }],
      new Set(),
      [],
      new Map([['01', 'proj']]),
    ).links;
  expect(verify(m)).toEqual([]);
  expect(verify({ ...m, text: m.title + '。下周验收防水样机。', nodes: a.nodes })).toEqual([]);
});
it('主体事实不得绕过项目负例和错误类型', () => {
  const m = {
    ...a,
    text: a.text + '不涉及远航计划。',
    goals: ['远航计划验收防水样机'],
    nodes: [{ ...a.nodes[0], text: '远航计划验收防水样机' }],
  };
  expect(run([m], [fact('01')], [project], new Set(), [], new Map([['01', 'proj']])).links).toEqual([]);
  const same = { ...project, name };
  const org = {
    ...a,
    goals: [name + '安排防水样机'],
    nodes: [{ ...a.nodes[0], text: name + '验收防水样机' }],
  };
  expect(run([org], [fact('01')], [same], new Set(), [], new Map([['01', 'proj']])).links).toEqual([]);
});
it('无正文不能当作工作证据，仍须计入无参照样本分母', async () => {
  const { workSample } = await import('../../../scripts/knowledge/meeting-work.js');
  const docs = [a, { ...b, text: '' }, { ...c, when: '' }];
  const rows = workEvidence('w', docs, [fact('01'), fact('02'), fact('03')]);
  const result = workSample(
    docs.map((t) => t.id),
    rows,
    new Set(['01']),
  );
  expect(result.all).toEqual({ records: 3, eligible: 1, typed: 1, objects: 1 });
  expect(result.gap).toEqual({ records: 2, eligible: 0, typed: 0, objects: 0 });
  expect(result.gapIds).toEqual(['02', '03']);
});
