import { expect, it } from 'vitest';
import { memberScopeIndex } from '../../../src/modules/content-library/views/memberScopes.js';

const members = [
  { kind: 'meeting_question', id: 'q1' },
  { kind: 'meeting_question', id: 'q2' },
  { kind: 'document', id: 'a1' },
  { kind: 'discussion', id: 'a2' },
  { kind: 'document', id: 'a3' },
];
const scopes = [
  { id: 's-b', name: '保租房', kind: 'project' },
  { id: 's-a', name: '南京城市更新', kind: 'client' },
];
const rows = {
  questions: [
    { id: 'q1', scope_ids: ['s-b', 's-a'] },
    { id: 'q2', scope_ids: [] },
  ],
  assets: [
    { id: 'a1', scope_id: 's-b' },
    { id: 'a2', scope_id: null },
    { id: 'a3', scope_id: 's-gone' },
  ],
  scopes,
};
const key = (kind: string, id: string) => JSON.stringify([kind, id]);

it('问题取 scope_ids、文档与讨论取 scopeId，按 kind:id 归集，顺序按分组固定', () => {
  const index = memberScopeIndex(members, rows);
  expect(index.get(key('meeting_question', 'q1'))).toEqual({
    scopeIds: ['s-b', 's-a'],
    scopeNames: ['保租房', '南京城市更新'],
    scopeKinds: ['project', 'client'],
  });
  expect(index.get(key('document', 'a1'))).toEqual({
    scopeIds: ['s-b'],
    scopeNames: ['保租房'],
    scopeKinds: ['project'],
  });
  // 首个即主分组：前端泳道按 scopeNames[0] 分组，顺序必须由服务端固定
  expect(index.get(key('meeting_question', 'q1'))!.scopeNames[0]).toBe('保租房');
});

it('空 scope、未知 scope（分组已删）和未出现在查询结果里的成员都不产生条目', () => {
  const index = memberScopeIndex(members, rows);
  expect(index.has(key('meeting_question', 'q2'))).toBe(false);
  expect(index.has(key('discussion', 'a2'))).toBe(false);
  expect(index.has(key('document', 'a3'))).toBe(false);
  expect(index.size).toBe(2);
});

it('同名分组去重，行序与成员序打乱后结果不变', () => {
  const shuffled = memberScopeIndex([...members].reverse(), {
    questions: [...rows.questions].reverse(),
    assets: [...rows.assets].reverse(),
    scopes: [...rows.scopes].reverse(),
  });
  const straight = memberScopeIndex(members, rows);
  expect([...shuffled.entries()].sort()).toEqual([...straight.entries()].sort());
  const duplicated = memberScopeIndex(members, {
    ...rows,
    questions: [{ id: 'q1', scope_ids: ['s-a', 's-b', 's-a'] }],
  });
  expect(duplicated.get(key('meeting_question', 'q1'))!.scopeIds).toEqual(['s-b', 's-a']);
});

it('查询结果缺失或表未就绪时返回空索引，不抛错', () => {
  expect(memberScopeIndex(members, {}).size).toBe(0);
  expect(memberScopeIndex(members, { questions: null, assets: undefined, scopes: null }).size).toBe(0);
  expect(memberScopeIndex([], rows).size).toBe(0);
});

it('旧主题容器（kind=topic）与缺失 kind 的 scope 不进入索引', () => {
  const index = memberScopeIndex(members, {
    questions: [
      { id: 'q1', scope_ids: ['s-topic'] },
      { id: 'q2', scope_ids: ['s-nokind'] },
    ],
    assets: [{ id: 'a1', scope_id: 's-topic' }],
    scopes: [
      { id: 's-topic', name: '装修信托', kind: 'topic' },
      { id: 's-nokind', name: '无 kind 分组' },
    ],
  });
  expect(index.size).toBe(0);
});

it('项目优先于相关方：主分组永远是项目，哪怕相关方名字更靠前', () => {
  const index = memberScopeIndex([{ kind: 'meeting_question', id: 'q1' }], {
    questions: [{ id: 'q1', scope_ids: ['s-c1', 's-p1'] }],
    scopes: [
      { id: 's-c1', name: '阿里', kind: 'client' },
      { id: 's-p1', name: '保租房', kind: 'project' },
    ],
  });
  expect(index.get(key('meeting_question', 'q1'))).toEqual({
    scopeIds: ['s-p1', 's-c1'],
    scopeNames: ['保租房', '阿里'],
    scopeKinds: ['project', 'client'],
  });
});

it('多个相关方按名称稳定排序，同名按 id 兜底', () => {
  const index = memberScopeIndex([{ kind: 'meeting_question', id: 'q1' }], {
    questions: [{ id: 'q1', scope_ids: ['s-c2', 's-c1', 's-c3'] }],
    scopes: [
      { id: 's-c2', name: 'B 公司', kind: 'client' },
      { id: 's-c1', name: 'A 公司', kind: 'client' },
      { id: 's-c3', name: 'A 公司', kind: 'client' },
    ],
  });
  expect(index.get(key('meeting_question', 'q1'))!.scopeNames).toEqual(['A 公司', 'A 公司', 'B 公司']);
  expect(index.get(key('meeting_question', 'q1'))!.scopeIds).toEqual(['s-c1', 's-c3', 's-c2']);
});

it('混合 project / client / topic 时主分组正确，topic 完全不出现', () => {
  const index = memberScopeIndex([{ kind: 'document', id: 'a1' }], {
    assets: [{ id: 'a1', scope_id: 's-topic' }, { id: 'a1', scope_id: 's-c1' }, { id: 'a1', scope_id: 's-p1' }],
    scopes: [
      { id: 's-topic', name: '装修信托', kind: 'topic' },
      { id: 's-c1', name: '阿里', kind: 'client' },
      { id: 's-p1', name: '保租房', kind: 'project' },
    ],
  });
  const ref = index.get(key('document', 'a1'))!;
  expect(ref.scopeNames).toEqual(['保租房', '阿里']);
  expect(ref.scopeKinds).toEqual(['project', 'client']);
  expect(ref.scopeNames).not.toContain('装修信托');
});

it('只有旧主题时成员不产生条目（不回退到 topic）', () => {
  const index = memberScopeIndex([{ kind: 'meeting_question', id: 'q1' }], {
    questions: [{ id: 'q1', scope_ids: ['s-topic'] }],
    scopes: [{ id: 's-topic', name: '租金贷款', kind: 'topic' }],
  });
  expect(index.has(key('meeting_question', 'q1'))).toBe(false);
});
