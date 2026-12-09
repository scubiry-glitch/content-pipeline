// A3.3 知识图谱树 + 生长诊断组件与模型测试（ADR-006 吸收计划）
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  DIAGNOSTIC_LIST,
  buildKnowledgeGraphTree,
  type KnowledgeGraphData,
} from './graphModel';
import { GraphTreeView } from './GraphTreeView';

function sampleGraph(): KnowledgeGraphData {
  return {
    domains: [
      { id: 'd1', name: '金融合作', subjectIds: ['s1'] },
    ],
    subjects: [
      { id: 's1', name: '江苏银行' },
      { id: 's2', name: '贵阳旅居' },
    ],
    topics: [
      { id: 't1', label: '协议与风控' },
      { id: 't2', label: '房源上线' },
    ],
    groups: [],
    lines: [
      {
        key: 'line-1',
        label: '江苏银行支付通道合作',
        subjectIds: ['s1'],
        topicId: 't1',
        fixed: false,
        facet: null,
        groupIds: [],
        memberCount: 6,
        status: 'active',
        flags: ['active', 'okr_candidate'],
        signal: { count: 6, high: 3, score5: 4.3, tier: 'high' },
        content: { qualified: true, reasons: [] },
      },
      {
        key: 'line-2',
        label: '未分类讨论',
        subjectIds: ['s2'],
        topicId: null,
        fixed: false,
        facet: null,
        groupIds: [],
        memberCount: 1,
        status: 'dirty',
        flags: ['dirty', 'new'],
        signal: { count: 1, high: 0, score5: 2.7, tier: 'mid' },
        content: { qualified: false, reasons: ['证据厚度不足'] },
      },
    ],
    diagnostics: {
      new: 1,
      active: 1,
      stable: 0,
      dirty: 1,
      split_review: 0,
      anchor_candidate: 0,
      archived: 0,
      okr_candidate: 1,
    },
    reviewCount: 2,
  };
}

describe('A3.3 知识图谱树模型', () => {
  it('覆盖全部 8 类生长诊断标志', () => {
    expect(DIAGNOSTIC_LIST.map((d) => d.key)).toEqual([
      'new',
      'active',
      'stable',
      'dirty',
      'split_review',
      'anchor_candidate',
      'archived',
      'okr_candidate',
    ]);
  });

  it('按 领域 -> 主体 -> 故事线 分层组织，未分领域主体归入未归属领域而不丢失', () => {
    const tree = buildKnowledgeGraphTree(sampleGraph(), { diagnostic: 'all', query: '' });
    expect(tree.totalLines).toBe(2);
    expect(tree.domains.map((d) => d.name)).toEqual(['金融合作', '未归属领域']);
    expect(tree.domains[0].subjects[0].name).toBe('江苏银行');
    expect(tree.domains[0].subjects[0].lines.map((l) => l.key)).toEqual(['line-1']);
    expect(tree.domains[1].subjects[0].name).toBe('贵阳旅居');
    expect(tree.domains[1].subjects[0].lines.map((l) => l.key)).toEqual(['line-2']);
  });

  it('按诊断状态（dirty）或关键词过滤准确收窄树节点', () => {
    const dirtyOnly = buildKnowledgeGraphTree(sampleGraph(), { diagnostic: 'dirty', query: '' });
    expect(dirtyOnly.totalLines).toBe(1);
    expect(dirtyOnly.domains).toHaveLength(1);
    expect(dirtyOnly.domains[0].subjects[0].lines[0].key).toBe('line-2');

    const byKw = buildKnowledgeGraphTree(sampleGraph(), { diagnostic: 'all', query: '支付通道' });
    expect(byKw.totalLines).toBe(1);
    expect(byKw.domains[0].subjects[0].lines[0].key).toBe('line-1');
  });
});

describe('A3.3 GraphTreeView 组件渲染', () => {
  it('渲染 8 类诊断计数、树节点与改主体/移领域/移线操作入口', () => {
    const graph = sampleGraph();
    const tree = buildKnowledgeGraphTree(graph, { diagnostic: 'all', query: '' });
    const html = renderToStaticMarkup(
      React.createElement(GraphTreeView, {
        graph,
        tree,
        activeDiagnostic: 'all',
        onSelectDiagnostic: () => {},
        onRenameSubject: () => {},
        onMoveSubjectDomain: () => {},
        onMoveStoryline: () => {},
      }),
    );

    expect(html).toContain('金融合作');
    expect(html).toContain('江苏银行');
    expect(html).toContain('江苏银行支付通道合作');
    expect(html).toContain('data-diag="dirty:1"');
    expect(html).toContain('data-diag="okr_candidate:1"');
    expect(html).toContain('改主体');
    expect(html).toContain('移领域');
    expect(html).toContain('移线');
  });

  it('行内只留异常信号：去掉评分与达标文案，机会/状态档不再行内渲染', () => {
    const graph = sampleGraph();
    const tree = buildKnowledgeGraphTree(graph, { diagnostic: 'all', query: '' });
    const html = renderToStaticMarkup(
      React.createElement(GraphTreeView, {
        graph,
        tree,
        activeDiagnostic: 'all',
        onSelectDiagnostic: () => {},
        onRenameSubject: () => {},
        onMoveSubjectDomain: () => {},
        onMoveStoryline: () => {},
      }),
    );

    // 异常档仍行内可见
    expect(html).toContain('脏归属');
    expect(html).toContain('待补厚');
    // 评分与达标文案已删除
    expect(html).not.toContain('分 4.3');
    expect(html).not.toContain('分 2.7');
    expect(html).not.toContain('内容达标');
    // 机会/状态档只出现在筛选条，不再进行内渲染
    const rowHtml = html.slice(html.indexOf('江苏银行支付通道合作'));
    expect(rowHtml).not.toContain('可升级 OKR');
    expect(rowHtml).not.toContain('活跃');
    expect(rowHtml).not.toContain('新芽');
  });

  it('诊断筛选条分组：需要处理永远排最前，状态默认折叠成一颗 chip', () => {
    const graph = sampleGraph();
    const tree = buildKnowledgeGraphTree(graph, { diagnostic: 'all', query: '' });
    const html = renderToStaticMarkup(
      React.createElement(GraphTreeView, {
        graph,
        tree,
        activeDiagnostic: 'all',
        onSelectDiagnostic: () => {},
        onRenameSubject: () => {},
        onMoveSubjectDomain: () => {},
        onMoveStoryline: () => {},
      }),
    );

    expect(html.indexOf('需要处理')).toBeGreaterThan(-1);
    expect(html.indexOf('需要处理')).toBeLessThan(html.indexOf('机会'));
    expect(html.indexOf('机会')).toBeLessThan(html.indexOf('状态（新芽 1 · 活跃 1 · 稳定 0 · 归档 0）'));
    // 状态组默认折叠：原 chips 不渲染
    expect(html).not.toContain('data-diag="new:1"');
    expect(html).not.toContain('data-diag="stable:0"');
    // 需要处理组只在 count>0 时出现
    expect(html).toContain('data-diag="dirty:1"');
    expect(html).not.toContain('data-diag="split_review:0"');
  });

  it('选中状态档时状态组自动展开，选中 chip 高亮', () => {
    const graph = sampleGraph();
    const tree = buildKnowledgeGraphTree(graph, { diagnostic: 'new', query: '' });
    const html = renderToStaticMarkup(
      React.createElement(GraphTreeView, {
        graph,
        tree,
        activeDiagnostic: 'new',
        filtered: true,
        onSelectDiagnostic: () => {},
        onRenameSubject: () => {},
        onMoveSubjectDomain: () => {},
        onMoveStoryline: () => {},
      }),
    );

    expect(html).toContain('data-diag="new:1"');
    expect(html).toContain('aria-pressed="true"');
  });

  it('默认无筛选视图淡出无异常行，筛选态下全部满色', () => {
    const graph = sampleGraph();
    const tree = buildKnowledgeGraphTree(graph, { diagnostic: 'all', query: '' });
    const props = {
      graph,
      tree,
      activeDiagnostic: 'all' as const,
      onSelectDiagnostic: () => {},
      onRenameSubject: () => {},
      onMoveSubjectDomain: () => {},
      onMoveStoryline: () => {},
    };
    const defaultHtml = renderToStaticMarkup(React.createElement(GraphTreeView, props));
    const filteredHtml = renderToStaticMarkup(
      React.createElement(GraphTreeView, { ...props, filtered: true }),
    );

    // line-1（活跃 + 可升级 OKR）无异常 → 淡出；line-2（脏归属）异常 → 满色
    expect(defaultHtml).toContain('opacity:0.55');
    expect(defaultHtml.match(/opacity:0\.55/g)).toHaveLength(1);
    expect(filteredHtml).not.toContain('opacity:0.55');
  });
});
