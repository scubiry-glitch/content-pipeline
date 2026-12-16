import { expect, it } from 'vitest';
import { scopeProfiles, type Feedback } from '../../../src/modules/meeting-notes/scope/scopeProfiles.js';
import type { BusinessMeeting } from '../../../src/modules/meeting-notes/scope/businessScope.js';

const scope = { id: 'p', name: '北岸改造', kind: 'project' as const, status: 'active' };
const client = { ...scope, id: 'k', kind: 'client' as const, name: '青禾公司' };
function doc(id: string, when: string): BusinessMeeting {
  return {
    id,
    when,
    text: '船闸检测记录' + id,
    title: '南渠船闸维修',
    goals: ['船闸电机维修和复检'],
    links: new Set(),
    nodes: [
      { kind: 'mn.decision', text: '南渠船闸电机改造后复检', key: 'd' + id },
      {
        kind: 'mn.commitment',
        text: '复检电机后交付船闸检测报告',
        key: 'c' + id,
        actor: 'engineer',
        decision: 'd' + id,
      },
    ],
  };
}
const a = doc('a', '01'),
  b = doc('b', '02'),
  m = doc('m', '04');
const yes = (row: BusinessMeeting): Feedback => ({
  meetingId: row.id,
  scopeId: 'p',
  at: row.when,
  signal: 'confirmed',
});
const feedback = [yes(a), yes(b)];
function predict(rows = [a, b, m], e = feedback, deny = new Set<string>()) {
  return scopeProfiles(rows, [scope, client], e, deny).get('m')!;
}
it('沿目标与执行人归属到没有被点名的项目，给出两场可追溯证据', () => {
  expect(predict()).toMatchObject([{ scopeId: 'p', action: 'bind', sources: ['a', 'b'] }]);
});
it('未来、同刻、无日期、系统标签、自身和同正文副本均不参与学习', () => {
  for (const at of ['04', '05', ''])
    expect(predict(undefined, [yes(a), { ...yes(b), at }]).some((t) => t.action === 'bind')).toBe(false);
  expect(predict([a, { ...b, when: '06' }, m]).some((t) => t.action === 'bind')).toBe(false);
  expect(
    predict([a, { ...b, text: a.text }, m], [...feedback, yes(m)]).some((t) => t.action === 'bind'),
  ).toBe(false);
  expect(predict([a, { ...b, text: m.text }, m]).some((t) => t.action === 'bind')).toBe(false);
  expect(
    predict(undefined, [yes(a), { ...yes(b), signal: 'automatic' }]).some((t) => t.action === 'bind'),
  ).toBe(false);
});
it('显式驳回和相似的历史反例都能阻止选择，未来反例无效', () => {
  const negative = doc('c', '03');
  const e: Feedback = { ...yes(negative), signal: 'rejected' };
  expect(predict(undefined, feedback, new Set(['m:p']))).toEqual([]);
  expect(predict([a, b, negative, m], [...feedback, e])[0]).toMatchObject({
    action: 'review',
    counterexample: 'c',
  });
  expect(predict([a, b, negative, m], [...feedback, { ...e, at: '05' }])[0].action).toBe('bind');
});
it('同一执行人但不同任务、项目竞争与歧义副本不能推成自动归属', () => {
  const unrelated = {
    ...m,
    title: '系统升级',
    goals: ['部署监控'],
    nodes: [{ kind: 'mn.commitment', key: 'c', actor: 'engineer', text: '安排安全培训' }],
  };
  expect(predict([a, b, unrelated]).some((t) => t.action === 'bind')).toBe(false);
  const q = { ...scope, id: 'q', name: '南岸改造' };
  const rows = scopeProfiles(
    [a, b, m],
    [scope, q],
    [...feedback, { ...yes(a), scopeId: 'q' }],
    new Set(),
  ).get('m')!;
  expect(rows.some((r) => r.action === 'bind')).toBe(false);
});
it('机构须有主体证据，不能从同项目推断所有合作方', () => {
  const clients = feedback.map((x) => ({ ...x, scopeId: 'k' }));
  expect(predict(undefined, clients).some((t) => t.action === 'bind')).toBe(false);
  const from = { ...m, text: m.text + '青禾公司负责检测', goals: ['青禾公司执行船闸电机维修和复检'] };
  expect(predict([a, b, from], clients)[0].action).toBe('bind');
});
it('已有项目以外的画像必须与语义召回一致，历史反例保留复核', async () => {
  const { applyProfiles } = await import('../../../src/modules/meeting-notes/scope/scopeProfiles.js');
  const profiles = new Map([['m', predict()]]);
  const run = (id: string) => applyProfiles([], profiles, [scope, client], new Map([['m', { scopeId: id }]]));
  expect(run('wrong')).toEqual([]);
  expect(run('p')).toMatchObject([{ meeting: 'm', scope: 'p', reason: 'profile' }]);
});
it('有不同项目记录的相同正文，不能作为任一项目的支持', () => {
  const copy = { ...a, id: 'copy' };
  const q = { ...scope, id: 'q', name: '南岸改造' };
  const rows = scopeProfiles(
    [a, copy, b, m],
    [scope, q],
    [...feedback, { ...yes(copy), scopeId: 'q' }],
    new Set(),
  ).get('m')!;
  expect(rows.every((r) => !r.sources.includes('a') && !r.sources.includes('copy'))).toBe(true);
});
it('复用本工作区花名册，只采纳真人和经本场确认的未分类人员，拒绝占位和悬空', async () => {
  const { rosterForBusiness } = await import('../../../src/modules/meeting-notes/scope/rosterForBusiness.js');
  const m = {
    ...a,
    nodes: ['p', 'old', 'placeholder', 'role', 'unknown', 'gone'].map((actor) => ({
      kind: 'mn.commitment',
      actor,
      key: actor,
      text: '检测',
    })),
  };
  const db = {
    query: async (sql: string, params?: unknown[]) => {
      expect(params?.[0]).toBe('w');
      expect(sql).toContain('workspace_id');
      if (sql.includes('mn_meeting_participants'))
        return {
          rows: ['old', 'placeholder', 'role'].map((person) => ({
            person,
            meetingId: 'a',
            label: 'x',
            id: person,
          })),
        };
      return {
        rows: [
          { id: 'p', kind: 'person' },
          { id: 'old', kind: null },
          { id: 'placeholder', kind: 'placeholder' },
          { id: 'role', kind: 'role' },
          { id: 'unknown', kind: null },
        ],
      };
    },
  };
  const { docs } = await rosterForBusiness(db, 'w', [m]);
  expect(docs[0].nodes.map((n) => n.actor)).toEqual(['p', 'old', undefined, undefined, undefined, undefined]);
  expect(m.nodes[2].actor).toBe('placeholder');
});
it('单位跟随有原文依据的本场身份，不能直接拿花名册当前单位给历史会议打标', async () => {
  const { rosterForBusiness } = await import('../../../src/modules/meeting-notes/scope/rosterForBusiness.js');
  const { sourceHash } = await import('../../../src/modules/meeting-notes/review/identitySource.js');
  const db = {
    query: async (sql: string) =>
      sql.includes('mn_meeting_participants')
        ? {
            rows: [
              {
                person: 'engineer',
                meetingId: 'a',
                id: '1',
                label: '甲',
                evidence: {
                  personId: 'engineer',
                  sourceHash: sourceHash(a.text),
                  facts: [{ field: '单位', value: '青禾公司', lines: [1] }],
                },
              },
            ],
          }
        : { rows: [{ id: 'engineer', kind: 'person', org: '后来的单位' }] },
  };
  const { docs } = await rosterForBusiness(db, 'w', [a, b]);
  expect(docs[0].organizations).toEqual(['青禾公司']);
  expect(docs[1].organizations).toEqual([]);
  expect((await rosterForBusiness(db, 'w', [{ ...a, text: '内容已修改' }])).docs[0].organizations).toEqual(
    [],
  );
  expect(scopeProfiles(docs, [client], [], new Set()).get('a')).toEqual([]);
});
it('同人跨会且题材相似仍要有任务延续，错误的关系目标不能替代任务', () => {
  const old = [a, b].map((p) => ({ ...p, nodes: [p.nodes[0], { ...p.nodes[1], text: '采购船闸液压泵' }] }));
  const target = { ...m, links: new Set(['a', 'b']), targets: new Set(['unrelated']) };
  expect(predict([...old, target]).some((r) => r.action === 'bind')).toBe(false);
});
it('公司、项目、人物统一按主体身份引用，同名不互认，角色跟随证据', async () => {
  const { subjectDirectory } = await import('../../../src/kernel/registry/index.js');
  const company = {
    id: 'co',
    kind: 'company' as const,
    workspaceId: 'w',
    name: '山川',
    aliases: ['山川集团'],
  };
  const project = { ...company, id: 'proj', kind: 'project' as const, aliases: [] };
  const person = { ...company, id: 'alice', kind: 'person' as const, aliases: [] };
  const directory = subjectDirectory('w', [
    company,
    project,
    person,
    { ...company, id: 'foreign', workspaceId: 'x' },
  ]);
  expect(directory.resolve('company', '山川集团')).toEqual(company);
  expect(directory.resolve('person', '山川')).toEqual(person);
  expect(directory.resolve('project', '山川')).toEqual(project);
  expect(directory.resolve('project', '山川集团')).toBeUndefined();
  expect(
    subjectDirectory('w', [company, { ...company, id: 'duplicate' }]).resolve('company', '山川'),
  ).toBeUndefined();
});
it('未解析出真人时，保留本场决策与承诺共同指向的公司，但不能跨会认人', async () => {
  const { businessPlan } = await import('../../../src/modules/meeting-notes/scope/businessScope.js');
  const local = {
    ...a,
    text: '青禾公司进行船闸维修',
    nodes: [
      { key: '1', kind: 'mn.decision', text: '定由青禾公司维修船闸' },
      { key: '2', kind: 'mn.commitment', text: '青禾公司修理船闸电机', decision: '1' },
    ],
  };
  const follow = { ...m, links: new Set(['a']), targets: new Set(['2']) };
  expect(businessPlan([local, follow], [client], [], new Set())).toEqual([
    { meeting: 'a', scope: 'k', reason: 'execution' },
  ]);
});
it('公司在本场目标与具体履约中同时出现，匿名发言也可按公司归类', async () => {
  const { businessPlan } = await import('../../../src/modules/meeting-notes/scope/businessScope.js');
  const task = { key: '2', kind: 'mn.commitment', text: '青禾公司修理船闸电机' };
  const local = {
    ...a,
    text: '通知青禾公司进行船闸维修',
    goals: ['安排青禾公司完成船闸维修'],
    nodes: [task],
  };
  expect(businessPlan([local], [client], [], new Set())).toHaveLength(1);
  expect(businessPlan([{ ...local, goals: [], nodes: [task, task] }], [client], [], new Set())).toEqual([]);
});
it('同一单位简称对应多家公司时保留原证据，但不得确认单位身份', async () => {
  const { rosterForBusiness } = await import('../../../src/modules/meeting-notes/scope/rosterForBusiness.js');
  const { sourceHash } = await import('../../../src/modules/meeting-notes/review/identitySource.js');
  const db = {
    query: async (sql: string) => {
      if (sql.includes('kernel_registry_entries'))
        return {
          rows: ['a', 'b'].map((id) => ({ id, role: 'company', name: id + '有限公司', aliases: ['青禾'] })),
        };
      if (sql.includes('mn_meeting_participants'))
        return {
          rows: [
            {
              person: 'engineer',
              meetingId: 'a',
              id: '1',
              label: '甲',
              evidence: {
                personId: 'engineer',
                sourceHash: sourceHash(a.text),
                facts: [{ field: '单位', value: '青禾', lines: [1] }],
              },
            },
          ],
        };
      return { rows: [{ id: 'engineer', kind: 'person' }] };
    },
  };
  const { docs } = await rosterForBusiness(db, 'w', [a]);
  expect(docs[0].organizations).toEqual(['青禾']);
  expect(docs[0].nodes[1].organization).toBeUndefined();
});
