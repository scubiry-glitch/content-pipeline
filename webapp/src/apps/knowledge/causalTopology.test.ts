// 因果拓扑（DAG）分类与证据展示层净化单测
import { describe, it, expect, vi } from 'vitest';
import { classifyCausalTopology, type UnifiedCausalEdge } from './storylinesModel';

const edge = (from: string, to: string, days: number | null = null): UnifiedCausalEdge => ({
  from,
  to,
  relLabel: null,
  days,
  confidence: 'temporal',
});

describe('classifyCausalTopology', () => {
  it('单链：每个节点 in/out ≤ 1 → chain，主链覆盖全部节点', () => {
    const topo = classifyCausalTopology([edge('a', 'b', 3), edge('b', 'c', 5)]);
    expect(topo.kind).toBe('chain');
    expect(topo.mainPath).toEqual(['a', 'b', 'c']);
    expect(topo.mergeCount).toBe(0);
    expect(topo.branchCount).toBe(0);
    expect(topo.cycleEdges).toEqual([]);
  });

  it('分叉：主链取节点数最多的源→汇路径', () => {
    const topo = classifyCausalTopology([
      edge('a', 'b'),
      edge('a', 'c'),
      edge('b', 'd'),
      edge('c', 'e'),
      edge('d', 'f'),
    ]);
    expect(topo.kind).toBe('branchy');
    expect(topo.mainPath.length).toBe(4); // a → b → d → f
    expect(topo.mainPath[0]).toBe('a');
    expect(topo.mainPath[topo.mainPath.length - 1]).toBe('f');
    expect(topo.branchCount).toBeGreaterThan(0);
    // 主链标记必须自洽
    const mainEdges = topo.edges.filter((e) => e.isMainPath);
    expect(mainEdges.length).toBe(topo.mainPath.length - 1);
  });

  it('节点数相同时以累计天数更长的路径为主链', () => {
    const topo = classifyCausalTopology([
      edge('a', 'b', 1),
      edge('b', 'c', 1),
      edge('a', 'x', 30),
      edge('x', 'c', 30),
    ]);
    expect(topo.mainPath.length).toBe(3);
    expect(topo.mainPath).toEqual(['a', 'x', 'c']);
  });

  it('成环与时序违例的边被排除出拓扑并单独列出', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const topo = classifyCausalTopology(
      [edge('a', 'b'), edge('b', 'a'), edge('b', 'c')],
      (id) => (id === 'b' ? '2026-11-20T00:00:00Z' : id === 'a' ? '2026-11-10T00:00:00Z' : '2026-11-25T00:00:00Z'),
    );
    expect(topo.edges.map((e) => `${e.from}->${e.to}`)).toEqual(['a->b', 'b->c']);
    expect(topo.cycleEdges.length).toBeGreaterThan(0);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('from.at 晚于 to.at 的边不进拓扑', () => {
    const topo = classifyCausalTopology(
      [edge('late', 'early'), edge('early', 'next')],
      (id) => ({ late: '2026-12-01T00:00:00Z', early: '2026-11-01T00:00:00Z', next: '2026-12-20T00:00:00Z' })[id] ?? null,
    );
    expect(topo.edges.some((e) => e.from === 'late')).toBe(false);
    expect(topo.cycleEdges.some((e) => e.from === 'late' && e.to === 'early')).toBe(true);
  });

  it('空输入返回空拓扑', () => {
    const topo = classifyCausalTopology([]);
    expect(topo.kind).toBe('chain');
    expect(topo.mainPath).toEqual([]);
    expect(topo.edges).toEqual([]);
  });
});

// —— 渲染层：三种拓扑档位与待复核区 ——
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { CausalSpine } from './CausalSpine';
import type { StorylineDetailData } from './storylinesModel';

function detailWith(members: Array<{ kind: 'document' | 'meeting_question' | 'discussion'; id: string; title: string; at: string }>): StorylineDetailData {
  return {
    key: 'line-1',
    label: '测试故事线',
    subjectIds: [],
    topicId: null,
    fixed: false,
    facet: null,
    groupIds: [],
    memberCount: members.length,
    status: 'active',
    flags: ['active'],
    signal: { count: members.length, high: members.length, score5: 4, tier: 'high' },
    content: { qualified: true, reasons: [] },
    members: members.map((m) => ({ ...m, origins: [] })),
    origins: [],
  };
}

const M = [
  { kind: 'document' as const, id: 'd1', title: '一期协议', at: '2026-11-01T00:00:00Z' },
  { kind: 'document' as const, id: 'd2', title: '二期协议', at: '2026-11-05T00:00:00Z' },
  { kind: 'meeting_question' as const, id: 'q1', title: '授信范围？', at: '2026-11-10T00:00:00Z' },
  { kind: 'discussion' as const, id: 'g1', title: '群讨论纪要', at: '2026-11-15T00:00:00Z' },
  { kind: 'document' as const, id: 'd3', title: '三期补充', at: '2026-11-20T00:00:00Z' },
];

const render = (edges: UnifiedCausalEdge[]) =>
  renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(CausalSpine, {
        detail: detailWith(M),
        edges,
        stages: [],
      }),
    ),
  );

// CausalSpine 尾部有 <Link>（main 侧加入），静态渲染必须有 Router 上下文
const renderNode = (el: React.ReactElement) =>
  renderToStaticMarkup(React.createElement(MemoryRouter, null, el));

describe('CausalSpine 渲染档位', () => {
  it('chain：渲染文字链，不出 SVG 拓扑图', () => {
    const html = render([edge('document:d1', 'document:d2', 4)]);
    expect(html).toContain('因果链速读');
    expect(html).toContain('+4天');
    expect(html).not.toContain('<svg');
  });

  it('branchy：渲染分层 SVG 拓扑，主链实线 / 次级边虚线', () => {
    const html = render([
      edge('document:d1', 'document:d2', 4),
      edge('document:d1', 'meeting_question:q1', 9),
      edge('document:d2', 'document:d3', 15),
    ]);
    expect(html).toContain('<svg');
    expect(html).toContain('stroke-dasharray');
    expect(html).toContain('+4天');
  });

  it('待复核区：成环/时序违例的边不进拓扑图', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const html = render([
      edge('document:d1', 'document:d2', 4),
      edge('document:d3', 'document:d1', 10), // from 晚于 to
    ]);
    expect(html).toContain('待复核');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('只有 1 条带日期成员时，时间线仍然渲染该行（不被因果提示吃掉）', () => {
    const html = renderNode(
      React.createElement(CausalSpine, {
        detail: detailWith([{ kind: 'document', id: 'd1', title: '唯一带日期的文档', at: '2026-11-01T00:00:00Z' }]),
        edges: [],
        stages: [],
      }),
    );
    expect(html).toContain('唯一带日期的文档');
    expect(html).toContain('按时间演进（1 条）');
    expect(html).toContain('需要 ≥2 条带日期的证据才能推断因果链'); // 因果区提示仍在
  });

  it('全部成员无日期时，未记录日期的成员直接展开成行', () => {
    const html = renderNode(
      React.createElement(CausalSpine, {
        detail: detailWith([
          { kind: 'document', id: 'd1', title: '无日期文档甲', at: '' },
          { kind: 'discussion', id: 'g1', title: '无日期讨论乙', at: '' },
        ]),
        edges: [],
        stages: [],
      }),
    );
    expect(html).toContain('无日期文档甲');
    expect(html).toContain('无日期讨论乙');
    expect(html).toContain('按时间演进（2 条）');
  });

  it('按时间演进：传入折叠后的成员时只列代表成员，标题注明折叠条数，行内显示折叠说明', () => {
    const all = [
      { kind: 'meeting_signal', id: 'd1', title: '决议甲', at: '2026-11-01T00:00:00Z' },
      { kind: 'meeting_signal', id: 'c1', title: '承诺甲', at: '2026-11-01T00:00:00Z' },
      { kind: 'document', id: 'x1', title: '文档乙', at: '2026-11-03T00:00:00Z' },
    ];
    const shown = [
      { ...all[0], signalType: 'decision', merged: { duplicates: 0, similar: 1, variants: ['承诺甲'], foldedKeys: ['meeting_signal:c1'], alsoTypes: ['commitment'] } },
      all[2],
    ];
    const html = renderNode(
      React.createElement(CausalSpine, {
        detail: detailWith(all as never),
        displayMembers: shown as never,
        edges: [],
        stages: [],
      }),
    );
    expect(html).toContain('按时间演进（2 条，已折叠 1 条重复或相似）');
    expect(html).toContain('另有 1 条相似记录（含承诺）');
    expect(html).not.toContain('>承诺甲<');
  });

  it('阶段只在「按时间演进」里出现一次，不再单列「线内时间推进」', () => {
    const html = renderNode(
      React.createElement(CausalSpine, {
        detail: detailWith(M),
        edges: [],
        stages: [
          { name: '一期落地', summary: '两份协议', at: '2026-11-01T00:00:00Z', eventIds: ['document:d1', 'document:d2'] },
          { name: '三期补充阶段', summary: null, at: '2026-11-20T00:00:00Z', eventIds: ['document:d3'] },
        ],
        onNameStages: () => {},
      }),
    );
    expect(html).not.toContain('线内时间推进');
    expect(html).toContain('按时间演进（5 条 · 2 个阶段）');
    expect(html.split('一期落地').length - 1).toBe(1);
    expect(html.split('三期补充阶段').length - 1).toBe(1);
    expect(html).toContain('✎ 阶段命名');
    expect(html).not.toContain('未落在时间线上的阶段');
  });

  it('成员没有日期或在别的线上的阶段补在时间线末尾，带成员 chip', () => {
    const html = renderNode(
      React.createElement(CausalSpine, {
        detail: detailWith([{ kind: 'document', id: 'd1', title: '无日期文档甲', at: '' }]),
        edges: [],
        stages: [
          { name: '立项', summary: '确定合作意向', at: '2026-11-01T00:00:00Z', eventIds: ['document:d1', 'document:missing'] },
          { name: '', summary: null, at: '2026-12-01T00:00:00Z', eventIds: [] },
        ],
        onNameStages: () => {},
      }),
    );
    expect(html).not.toContain('线内时间推进');
    expect(html).toContain('未落在时间线上的阶段');
    expect(html).toContain('立项');
    expect(html).toContain('确定合作意向');
    expect(html).toContain('第 2 阶段'); // 未命名阶段回落
    expect(html).toContain('无日期文档甲'); // 阶段成员 chip
    expect(html).toContain('跨线'); // 解析不到的节点标为跨线
    expect(html).toContain('✎ 阶段命名');
  });

  it('无阶段时不出阶段命名按钮和阶段计数', () => {
    const html = render([]);
    expect(html).not.toContain('线内时间推进');
    expect(html).not.toContain('阶段命名');
    expect(html).toContain('按时间演进（5 条）');
  });

  it('无日期证据时给出可行动的空态指引', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(CausalSpine, {
          detail: detailWith([{ kind: 'document', id: 'd1', title: '无日期文档', at: '' }]),
          edges: [],
          stages: [],
        }),
      ),
    );
    expect(html).toContain('需要 ≥2 条带日期的证据才能推断因果链');
  });
});
