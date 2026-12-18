// A3.4 故事线列表（专题 / 时间流）与详情 5 组视图组件单测（旧 8 视图 URL 仍兼容）
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import {
  STORYLINE_DETAIL_TABS,
  analysisSectionOfTab,
  parseDetailTab,
  sortStorylines,
  sortStorylineMembersByTime,
  type StorylineDetailData,
} from './storylinesModel';
import { StorylineDetailView } from './StorylineDetailView';
import type { Detail as RichDetail } from './storiesApi';

function sampleDetail(): StorylineDetailData {
  return {
    key: 'line-jsb',
    label: '江苏银行支付通道合作',
    subjectIds: ['s1'],
    topicId: 't1',
    fixed: true,
    facet: null,
    groupIds: [],
    memberCount: 2,
    status: 'active',
    flags: ['active'],
    signal: { count: 2, high: 2, score5: 4.5, tier: 'high' },
    content: { qualified: true, reasons: [] },
    members: [
      { kind: 'document', id: 'doc-2', title: '二期协议草案', at: '2026-11-20T08:00:00Z', origins: ['o1'] },
      { kind: 'meeting_question', id: 'q-1', title: '授信范围如何界定？', at: '2026-11-10T08:00:00Z', origins: ['o1'] },
    ],
    origins: [{ key: 'o1', label: '原始路由' }],
  };
}

function sampleRichDetail(): RichDetail {
  const detail = sampleDetail();
  return {
    ...detail,
    topicLabel: '协议与风控',
    subjectNames: ['江苏银行'],
    goal: { text: '', confirmed: false, revision: 0, confirmedAt: null },
    editable: true,
    members: detail.members.map(m => ({
      key: JSON.stringify([m.kind, m.id]), kind: m.kind, id: m.id, title: m.title ?? m.id,
      at: m.at ?? null, signalTier: null, pinned: false,
    })),
    causality: {
      steps: [
        { at: '2026-11-10T08:00:00Z', eventIds: ['["meeting_question","q-1"]'] },
        { at: '2026-11-20T08:00:00Z', eventIds: ['["document","doc-2"]'] },
      ],
      edges: [{ from: '["meeting_question","q-1"]', to: '["document","doc-2"]', lagDays: 10, basis: 'temporal' }],
      undated: [],
    },
    handoffs: [], relatedLines: [], analysis: [], documents: [],
  };
}

describe('A3.4 故事线模型', () => {
  it('详情视图收敛为 5 个页签（不含 A4.6 信息图）', () => {
    expect(STORYLINE_DETAIL_TABS.map((t) => t.key)).toEqual([
      'overview',
      'timeline_causal',
      'members',
      'analysis',
      'relatedDocs',
    ]);
  });

  it('旧 8 视图 URL 仍兼容：映射到新分组，未知值回落总览', () => {
    expect(parseDetailTab('timeline')).toBe('timeline_causal');
    expect(parseDetailTab('causality')).toBe('timeline_causal');
    expect(parseDetailTab('fiveW2H')).toBe('analysis');
    expect(parseDetailTab('consensus')).toBe('analysis');
    expect(parseDetailTab('factCheck')).toBe('analysis');
    expect(parseDetailTab('members')).toBe('members');
    expect(parseDetailTab(null)).toBe('overview');
    expect(parseDetailTab('不存在的视图')).toBe('overview');
  });

  it('旧分析类深链保留首选小节', () => {
    expect(analysisSectionOfTab('fiveW2H')).toBe('fiveW2H');
    expect(analysisSectionOfTab('consensus')).toBe('consensus');
    expect(analysisSectionOfTab('factCheck')).toBe('factCheck');
    expect(analysisSectionOfTab('analysis')).toBeNull();
    expect(analysisSectionOfTab('overview')).toBeNull();
  });

  it('sortStorylines 区分专题视图（高分/厚证据优先）与时间流视图（活跃优先）', () => {
    const list = [
      { key: 'a', label: 'A', memberCount: 2, status: 'new' as const, flags: ['new' as const], signal: { count: 2, high: 0, score5: 2.5, tier: 'low' as const }, content: { qualified: false, reasons: [] }, subjectIds: [], topicId: null, fixed: false, facet: null, groupIds: [] },
      { key: 'b', label: 'B', memberCount: 8, status: 'active' as const, flags: ['active' as const], signal: { count: 8, high: 4, score5: 4.6, tier: 'high' as const }, content: { qualified: true, reasons: [] }, subjectIds: [], topicId: null, fixed: true, facet: null, groupIds: [] },
    ];
    expect(sortStorylines(list, 'topic').map((l) => l.key)).toEqual(['b', 'a']);
    expect(sortStorylines(list, 'stream').map((l) => l.key)).toEqual(['b', 'a']);
  });

  it('sortStorylineMembersByTime 按时间升序排列成员', () => {
    const ordered = sortStorylineMembersByTime(sampleDetail().members);
    expect(ordered.map((m) => m.id)).toEqual(['q-1', 'doc-2']);
  });
});

describe('A3.4 StorylineDetailView 组件渲染', () => {
  it('概览视图展示全部 5 个页签与已确认目标标记', () => {
    const html = renderToStaticMarkup(
      React.createElement(StorylineDetailView, {
        detail: sampleDetail(),
        activeTab: 'overview',
        onSelectTab: () => {},
        goal: {
          line_key: 'line-jsb',
          goal: '2026Q4 完成支付通道签约',
          confirmed: true,
          source: 'manual',
          updated_at: '2026-12-08T00:00:00Z',
        },
        causalityEdges: [],
        consensusItems: [],
        onSaveGoal: () => {},
      }),
    );

    for (const tab of STORYLINE_DETAIL_TABS) {
      expect(html).toContain(tab.label);
    }
    expect(html).toContain('2026Q4 完成支付通道签约');
    expect(html).toContain('已确认');
    // 去噪：详情页不再直接展示 route:… 标识
    expect(html).not.toContain('故事线标识');
  });

  it('相关文档视图仅列出 document 类型成员且包含节点链接', () => {
    const html = renderToStaticMarkup(
      React.createElement(StorylineDetailView, {
        detail: sampleDetail(),
        activeTab: 'relatedDocs',
        onSelectTab: () => {},
        goal: null,
        causalityEdges: [],
        consensusItems: [],
        onSaveGoal: () => {},
      }),
    );
    expect(html).toContain('二期协议草案');
    expect(html).not.toContain('授信范围如何界定');
  });

  it('旧 causality 深链落到「时间线与因果」，节点键解析为可读标题且只出现 +N天', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(StorylineDetailView, {
          detail: sampleDetail(),
          activeTab: 'causality',
          onSelectTab: () => {},
          goal: null,
          causalityEdges: [],
          consensusItems: [],
          onSaveGoal: () => {},
          richDetail: sampleRichDetail(),
        }),
      ),
    );
    expect(html).toContain('授信范围如何界定？');
    expect(html).toContain('二期协议草案');
    expect(html).toContain('+10天');
    expect(html).not.toContain('时序推断');
    expect(html).not.toContain('时序交接候选');
    expect(html).not.toContain('[&quot;meeting_question&quot;');
    expect(html).not.toContain('["meeting_question"');
  });

  it.each([
    ['fiveW2H', '5W2H 结构化要素'],
    ['consensus', '共识与分歧'],
    ['factCheck', '事实核查'],
  ] as const)('旧 %s 深链落到分析洞察，且该小节排在最前', (activeTab, firstHeading) => {
    const richDetail = sampleRichDetail();
    richDetail.analysis = ['doc-2', 'q-1'].map(id => ({
      id, fiveW2H: { who: '财务部' }, consensus: ['按期验收'], divergence: [], tensions: [],
      claims: [{ claim: '已提交', status: '待核验', evidence: '交接单' }],
    }));
    const props = {
      detail: sampleDetail(), richDetail, activeTab, goal: null, causalityEdges: [],
      consensusItems: [], onSelectTab: () => {}, onSaveGoal: () => {},
    };
    const html = renderToStaticMarkup(React.createElement(StorylineDetailView, props));
    const heads = ['5W2H 结构化要素', '共识与分歧', '事实核查'];
    for (const h of heads) expect(html).toContain(h);
    // 三个小节都在，且深链指定的小节 DOM 顺序最靠前
    const positions = heads.map((h) => html.indexOf(h));
    expect(html.indexOf(firstHeading)).toBe(Math.min(...positions));
    expect(html).toContain('二期协议草案');
  });
});

describe('管理详情与阅读器共用业务阶段', () => {
  function renderTimeline(rich: RichDetail) {
    return renderToStaticMarkup(React.createElement(MemoryRouter, null,
      React.createElement(StorylineDetailView, {
        detail: sampleDetail(), activeTab: 'timeline_causal', onSelectTab: () => {},
        goal: null, causalityEdges: [], consensusItems: [], onSaveGoal: () => {},
        richDetail: rich, onNameStages: () => {},
        modelStages: [{ name: '旧时间组名称', summary: '旧摘要' }],
      })));
  }

  it('46 个时间组按业务阶段归段，不把日期待补算作阶段，也不按序号覆盖业务名称', () => {
    const rich = sampleRichDetail();
    rich.causality.steps = Array.from({ length: 46 }, () => rich.causality.steps[0]);
    rich.members = Array.from({length: 7}, (_,i) => ({
      ...rich.members[0], id: 'm'+i, key: 'k'+i, title: '证据 '+i,
      at: i===6 ? null : '2026-10-0'+(i+1)+'T12:00:00Z',
    }));
    rich.causality.evolution = {
      links: [], phases: rich.members.map((m,i) => ({
        id:'p'+i, name:'业务转折 '+i, start:m.at, end:m.at, lead:m.key, ids:[m.key],
        highlights:[m.key], turns:[], model:false, decisions:0, commitments:0, risks:0,
      })),
    };
    const html = renderTimeline(rich);
    expect(html).toContain('6 个阶段');
    expect(html.match(/data-stage="/g)).toHaveLength(6);
    expect(html).not.toContain('46 个阶段');
    expect(html).toContain('第 1 阶段 · 业务转折 0');
    expect(html).not.toContain('第 1 阶段 · 旧时间组名称');
    expect(html).toContain('未记录日期');
  });

  it('扩展数据仅含时间组时仍有时间线，不冒充业务阶段', () => {
    const html = renderTimeline(sampleRichDetail());
    expect(html).toContain('按时间演进');
    expect(html).not.toContain('个阶段');
    expect(html).not.toContain('data-stage=');
  });
});
