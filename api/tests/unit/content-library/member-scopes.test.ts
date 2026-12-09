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
  { id: 's-b', name: '保租房' },
  { id: 's-a', name: '南京城市更新' },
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

it('问题取 scope_ids、文档与讨论取 scopeId，按 kind:id 归集，顺序按主题名稳定', () => {
  const index = memberScopeIndex(members, rows);
  expect(index.get(key('meeting_question', 'q1'))).toEqual({
    scopeIds: ['s-b', 's-a'],
    scopeNames: ['保租房', '南京城市更新'],
  });
  expect(index.get(key('document', 'a1'))).toEqual({ scopeIds: ['s-b'], scopeNames: ['保租房'] });
  // 首个即主主题：前端泳道按 scopeNames[0] 分组，顺序必须由服务端固定
  expect(index.get(key('meeting_question', 'q1'))!.scopeNames[0]).toBe('保租房');
});

it('空 scope、未知 scope（主题已删）和未出现在查询结果里的成员都不产生条目', () => {
  const index = memberScopeIndex(members, rows);
  expect(index.has(key('meeting_question', 'q2'))).toBe(false);
  expect(index.has(key('discussion', 'a2'))).toBe(false);
  expect(index.has(key('document', 'a3'))).toBe(false);
  expect(index.size).toBe(2);
});

it('同名主题去重，行序与成员序打乱后结果不变', () => {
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
