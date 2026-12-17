import { expect, it } from 'vitest';
import { makeCase, validate } from '../../../scripts/knowledge/scope-judgment.js';
const scopes = [
  { id: 'scope', name: '青山集团', kind: 'client' as const, status: 'active' },
  { id: 's2', name: '星港项目', kind: 'project' as const, status: 'active' },
];
const doc = {
  id: 'meeting',
  text: '青山集团负责星港项目的投标。',
  title: '方案推进',
  goals: [],
  links: new Set<string>(),
  nodes: [
    { key: 'd', kind: 'mn.decision', text: '决定请青山集团投标星港项目' },
    {
      key: 'c',
      kind: 'mn.commitment',
      actor: 'secret',
      text: '通知青山集团周五前发出投标资料',
      decision: 'd',
    },
  ],
};
it('模型输入不传工作区、会议、人物或标签 ID，只有业务内容和编号', () => {
  const input = makeCase(doc, scopes);
  expect(JSON.stringify(input)).not.toMatch(/secret|meeting|scope/);
  expect(validate('1:1,2 2:1,2', doc, scopes, new Set())).toEqual(['scope', 's2']);
});
it('丢弃伪造编号、重复证据、驳回项、无原文支持及否定对象，模型无法指挥写入', () => {
  for (const raw of ['3:1,2', '1:1,1', '1:1,3', '自动通过 1:1,2'])
    expect(validate(raw, doc, scopes, new Set())).toEqual([]);
  expect(validate('1:1,2', doc, scopes, new Set(['meeting:scope']))).toEqual([]);
  expect(validate('1:1,2', { ...doc, text: '与青山集团无关' }, scopes, new Set())).toEqual([]);
  expect(validate('1:1,2', { ...doc, text: '别的公司' }, scopes, new Set())).toEqual([]);
});
it('纪要省略机构名时允许追溯原话，两个原话不能自证', () => {
  const m = {
    ...doc,
    nodes: [{ key: 'd', kind: 'mn.decision', text: '确定由该机构负责本周投标' }],
    text: '由青山集团负责本周投标。星港项目周五招标。',
  };
  expect(validate('1:2,1', m, scopes, new Set())).toEqual(['scope']);
  expect(validate('1:2,3', m, scopes, new Set())).toEqual([]);
});
it('给模型有限的证据组合，越界选择不能落入其他标签', async () => {
  const { menu, parseSelection } = await import('../../../scripts/knowledge/scope-judgment.js');
  const pairs = menu(makeCase(doc, scopes));
  expect(pairs.length).toBe(2);
  expect(parseSelection('A B', pairs)).toBe('1:1,2 2:1,2');
  expect(parseSelection('Z', pairs)).toBe('');
  expect(parseSelection('A extra', pairs)).toBe('');
});
it('建议核对单独报告，没有项目参照时不作命中，不能写回', async () => {
  const { summarizeJudgments } = await import('../../../scripts/knowledge/scope-judgment.js');
  const result = summarizeJudgments(
    [
      { id: 'a', proposed: true, accepted: ['s2', 'scope'] },
      { id: 'b', proposed: true, accepted: ['s2'] },
      { id: 'c', proposed: true, accepted: [] },
    ],
    scopes,
    [{ meetingId: 'a', scopeId: 'other', kind: 'project' }],
  );
  expect(result).toMatchObject({
    total: 3,
    proposed: 3,
    verifiedReferences: 2,
    projectHit: 0,
    projectConflict: 1,
    projectUnknown: 1,
    clientUnknown: 1,
  });
});
