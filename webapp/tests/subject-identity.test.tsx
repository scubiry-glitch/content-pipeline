import React from 'react';
import { act, create } from 'react-test-renderer';
import { expect, it } from 'vitest';
import { graphStatus, type SubjectIdentity } from '../src/api/subjectIdentity';
import {
  KbConfirmedRoutingRulesPanel,
  type ConfirmedRoutingRule,
} from '../src/apps/knowledge/KbConceptMountsSection';

it('路由标题只展示目标主体，详细词表区分关联、提示和冲突，旧版词表仍可查', () => {
  const rule: ConfirmedRoutingRule = {
    id: 's',
    label: '交付',
    topicId: 't',
    priority: 1,
    matchAny: ['验收'],
    subjectName: '青禾集团',
    subjectsAny: ['青禾集团', '乙公司', '专项', '同名'],
    bindings: [
      { kind: 'owner', term: '青禾' },
      { kind: 'related', term: '乙公司' },
      { kind: 'hint', term: '专项' },
      { kind: 'ambiguous', term: '同名' },
    ],
  };
  const old = { ...rule, id: 'old', subjectName: undefined, bindings: undefined, subjectsAny: ['旧公司'] };
  const view = create(<KbConfirmedRoutingRulesPanel rules={[rule, old]} loading={false} error={null} />);
  const text = JSON.stringify(view.toJSON());
  for (const term of ['关联主体 乙公司', '仅本规则提示 · 待核 专项', '同名歧义 · 未启用 同名', '旧公司']) {
    expect(text).toContain(term);
  }
  const summary = view.root.findAllByType('summary')[0];
  expect(summary.findAllByType('span')[0].children.join('')).toContain('青禾集团');
  expect(summary.findAllByType('span')[0].children.join('')).not.toContain('专项');
  act(() => view.root.findByType('input').props.onChange({ target: { value: '专项' } }));
  expect(view.root.findAllByType('summary')).toHaveLength(1);
});

it('图谱身份缺失、候选、冲突与确认状态分别展示', () => {
  const ref: SubjectIdentity = { workspaceId: 'w', kind: 'person', origin: 'roster', id: 'p' };
  expect(graphStatus(ref)).toBe('');
  expect(graphStatus({ ...ref, graph: { resolution: 'candidate', ids: ['g'] } })).toBe('图谱同名待核');
  expect(graphStatus({ ...ref, graph: { resolution: 'ambiguous', ids: [] } })).toBe('图谱名称冲突');
  expect(graphStatus({ ...ref, graph: { resolution: 'confirmed', ids: ['g'] } })).toBe('已关联图谱主体');
});
