// A3.6 节点详情、文档节点、路由管理、入库进度与运行状况组件测试
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  DocumentsTableView,
  NodeDetailView,
  RoutesRegistryView,
  IngestProgressView,
  RunsStatusView,
} from './KnowledgeOpsViews';

describe('A3.6 五类知识运营与详情组件渲染', () => {
  it('DocumentsTableView 渲染文档列表、信号层级与关键标记按钮', () => {
    const html = renderToStaticMarkup(
      React.createElement(DocumentsTableView, {
        items: [
          {
            id: 'doc-1',
            kind: 'document',
            title: '江苏银行合作白皮书',
            at: '2026-11-20T00:00:00Z',
            subjects: ['江苏银行'],
            signalTier: 'high',
            pinned: true,
            facets: ['项目 · 江苏银行'],
            parties: ['江苏银行'],
            groupId: null,
            confidentiality: 'internal',
            lineKeys: ['line-1'],
            reviewReason: null,
          },
        ],
        onTogglePin: () => {},
      }),
    );
    expect(html).toContain('江苏银行合作白皮书');
    expect(html).toContain('高信号');
    expect(html).toContain('取消关键');
  });

  it('NodeDetailView 渲染跨来源节点详情与关联故事线', () => {
    const html = renderToStaticMarkup(
      React.createElement(NodeDetailView, {
        node: {
          id: 'q-1',
          kind: 'meeting_question',
          title: '授信额度如何审批？',
          at: '2026-11-18T00:00:00Z',
          subjects: ['江苏银行'],
          signalTier: 'mid',
          pinned: false,
          facets: ['城市 · 南京'],
          parties: ['风控部'],
          groupId: null,
          confidentiality: 'secret',
          lineKeys: ['line-1'],
          reviewReason: '待人工归属',
        },
      }),
    );
    expect(html).toContain('授信额度如何审批？');
    expect(html).toContain('会议问题');
    expect(html).toContain('商密');
    expect(html).toContain('待人工归属');
    expect(html).toContain('line-1');
  });

  it('RoutesRegistryView 渲染待复核候选操作与已确认条目别名', () => {
    const html = renderToStaticMarkup(
      React.createElement(RoutesRegistryView, {
        entries: [
          { id: 'e1', kind: 'topic', name: '新候选议题', state: 'candidate', axis: null, aliases: [] },
          { id: 'e2', kind: 'entity', name: '江苏银行', state: 'confirmed', axis: null, aliases: ['苏行'] },
        ],
        onDecide: () => {},
        onAddAlias: () => {},
      }),
    );
    expect(html).toContain('新候选议题');
    expect(html).toContain('确认');
    expect(html).toContain('驳回');
    expect(html).toContain('江苏银行');
    expect(html).toContain('苏行');
  });

  it('IngestProgressView 准确渲染三类入库进度、每日计数、关键文档与失败列表', () => {
    const html = renderToStaticMarkup(
      React.createElement(IngestProgressView, {
        progress: {
          meeting: { ingested: 97 },
          document: { ingested: 768, archiveRecords: 773, cited: 522, factsDeferred: 246 },
          discussion: { ingested: 0, sourceConnected: false },
        },
        daily: [{ day: '2026-12-08', meeting: 2, document: 14, discussion: 0 }],
        pins: [{ origin: 'local', key: 'doc-1', assetId: 'doc-1', title: '核心方案', status: 'linked' }],
        failures: [{ kind: 'document', assetId: 'doc-bad', failureId: 'f1', stage: 'document-l1', at: '2026-12-08T01:00:00Z' }],
      }),
    );
    expect(html).toContain('97');
    expect(html).toContain('768');
    expect(html).toContain('核心方案');
    expect(html).toContain('document-l1');
    // 旧 /knowledge 路由保留原来的每日表格
    expect(html).toContain('每日入库统计');
    expect(html).not.toContain('kb-ingest-bars');
  });

  it('IngestProgressView 在 /kb 新壳里用堆叠柱展示每日入库，表格收进"查看数据表"', () => {
    const html = renderToStaticMarkup(
      React.createElement(IngestProgressView, {
        variant: 'studio',
        progress: {
          meeting: { ingested: 97 },
          document: { ingested: 768, archiveRecords: 773, cited: 522, factsDeferred: 246 },
          discussion: { ingested: 3, sourceConnected: true },
        },
        daily: [
          { day: '2026-12-07', meeting: 1, document: 2, discussion: 0 },
          { day: '2026-12-08', meeting: 2, document: 14, discussion: 1 },
        ],
        pins: [],
        failures: [],
      }),
    );
    expect(html).toContain('kb-ingest-bars');
    expect(html).toContain('合计 <strong>20</strong> 份');
    expect(html).toContain('查看数据表');
    expect(html).toContain('kb-kpi-card');
    expect(html).toContain('768');
    expect(html).not.toContain('每日入库统计');
  });

  it('RunsStatusView 准确展示质检状态、失败任务与待重拆队列', () => {
    const html = renderToStaticMarkup(
      React.createElement(RunsStatusView, {
        latestQc: { day: '2026-12-08', overall: 77, status: 'fail', dimensions: [], computed_at: '2026-12-08T04:15:00Z' },
        failureCount: 1,
        resplitCount: 3,
        reviewCount: 2,
      }),
    );
    expect(html).toContain('2026-12-08');
    expect(html).toContain('77 分');
    expect(html).not.toContain('7700%');
    expect(html).toContain('待重拆队列');
    expect(html).toContain('3');
  });
});
