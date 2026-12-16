// A3.2 知识透视矩阵组件与计算单元测试（ADR-006 吸收计划）
// 验收：组件测试；与 A3.1 /api/v1/knowledge/pivot 接口数字逐项一致；维度与后端 1:1 对齐
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { pivotDimensions as backendDimensions } from '../../../../api/src/modules/content-library/views/pivotDimensions';
import {
  PIVOT_DIMENSIONS,
  PIVOT_PRESETS,
  buildPivotTable,
  swapAxes,
  formatPivotCellLabel,
  dimensionAvailability,
  DEFAULT_PIVOT_AXES,
  PIVOT_EARLIER_BUCKET,
  PIVOT_FUTURE_BUCKET,
  type KnowledgePivotData,
} from './pivotModel';
import { PivotTableView } from './PivotTableView';

function samplePivotData(): KnowledgePivotData {
  return {
    row: 'subject',
    col: 'nodeType',
    dimensions: [...backendDimensions],
    rows: [
      { id: 's1', label: '江苏银行', total: 5 },
      { id: 's2', label: '贵阳旅居', total: 3 },
      { id: 's3', label: '空主题', total: 0 },
    ],
    cols: [
      { id: 'document', label: 'document', total: 6 },
      { id: 'meeting_question', label: 'meeting_question', total: 2 },
      { id: 'discussion', label: 'discussion', total: 0 },
    ],
    cells: [
      { row: 's1', col: 'document', count: 4 },
      { row: 's1', col: 'meeting_question', count: 1 },
      { row: 's2', col: 'document', count: 2 },
      { row: 's2', col: 'meeting_question', count: 1 },
    ],
    pairCount: 10,
    countedPairs: 8,
    grandTotal: 8,
  };
}

describe('A3.2 透视矩阵前后端维度契约与预设', () => {
  it('前端维度列表与后端 pivotDimensions 完全一致', () => {
    expect([...PIVOT_DIMENSIONS]).toEqual([...backendDimensions]);
  });

  it('包含能力矩阵预设且所有普通透视预设引用合法维度', () => {
    const cap = PIVOT_PRESETS.find((p) => p.id === 'capability-matrix');
    expect(cap).toBeDefined();
    expect(cap?.mode).toBe('capability');

    const dimSet = new Set<string>(PIVOT_DIMENSIONS);
    for (const p of PIVOT_PRESETS) {
      if (p.mode === 'pivot') {
        expect(dimSet.has(p.row)).toBe(true);
        expect(dimSet.has(p.col)).toBe(true);
      }
    }
  });

  it('swapAxes 正确互换行列维度', () => {
    expect(swapAxes('subject', 'nodeType')).toEqual({ row: 'nodeType', col: 'subject' });
  });
});

describe('A3.2 透视矩阵计算：合计、筛选与隐藏 0', () => {
  it('无筛选且不隐藏 0 时，行列合计与总计与接口数据完全一致', () => {
    const data = samplePivotData();
    const table = buildPivotTable(data, {
      rowFilter: '',
      colFilter: '',
      hideZero: false,
      sortBy: 'total_desc',
    });

    expect(table.grandTotal).toBe(data.grandTotal);
    expect(table.rows.map((r) => [r.id, r.total])).toEqual([
      ['s1', 5],
      ['s2', 3],
      ['s3', 0],
    ]);
    expect(table.cols.map((c) => [c.id, c.total])).toEqual([
      ['document', 6],
      ['meeting_question', 2],
      ['discussion', 0],
    ]);
    expect(table.maxCell).toBe(4);
  });

  it('hideZero=true 隐藏合计为 0 的行和列，总计保持不变', () => {
    const table = buildPivotTable(samplePivotData(), {
      rowFilter: '',
      colFilter: '',
      hideZero: true,
      sortBy: 'total_desc',
    });
    expect(table.rows.map((r) => r.id)).toEqual(['s1', 's2']);
    expect(table.cols.map((c) => c.id)).toEqual(['document', 'meeting_question']);
    expect(table.grandTotal).toBe(8);
  });

  it('按行/列关键字筛选后动态重算行列合计与总计', () => {
    const table = buildPivotTable(samplePivotData(), {
      rowFilter: '江苏',
      colFilter: '文档',
      hideZero: true,
      sortBy: 'label_asc',
    });
    expect(table.rows.map((r) => [r.id, r.total])).toEqual([['s1', 4]]);
    expect(table.cols.map((c) => [c.id, c.total])).toEqual([['document', 4]]);
    expect(table.grandTotal).toBe(4);
  });

  it('formatPivotCellLabel 将枚举值转为中文可读标签', () => {
    expect(formatPivotCellLabel('nodeType', 'document')).toBe('文档');
    expect(formatPivotCellLabel('nodeType', 'meeting_question')).toBe('会议问题');
    expect(formatPivotCellLabel('signalTier', 'mid')).toBe('中信号');
    expect(formatPivotCellLabel('confidential', 'secret')).toBe('商密');
    expect(formatPivotCellLabel('pinned', 'pinned')).toBe('关键节点');
  });
});

describe('A3.2 PivotTableView 组件渲染与数字一致性', () => {
  it('渲染单元格数值、行合计、列合计与总计且与接口一致', () => {
    const data = samplePivotData();
    const table = buildPivotTable(data, {
      rowFilter: '',
      colFilter: '',
      hideZero: true,
      sortBy: 'total_desc',
    });
    const html = renderToStaticMarkup(
      React.createElement(PivotTableView, {
        table,
        rowDim: data.row,
        colDim: data.col,
        selectedCell: null,
        onSelectCell: () => {},
      }),
    );

    expect(html).toContain('江苏银行');
    expect(html).toContain('贵阳旅居');
    expect(html).not.toContain('空主题');
    expect(html).toContain('文档');
    expect(html).toContain('会议问题');
    expect(html).toContain('行合计');
    expect(html).toContain('列合计');
    expect(html).toContain('data-grand-total="8"');
    expect(html).toContain('data-row-total="s1:5"');
    expect(html).toContain('data-col-total="document:6"');
    expect(html).toContain('data-cell="s1|document:4"');
  });

  it('空数据时如实显示空提示，不渲染虚假数字', () => {
    const emptyData: KnowledgePivotData = {
      row: 'subject',
      col: 'nodeType',
      dimensions: [...backendDimensions],
      rows: [],
      cols: [],
      cells: [],
      pairCount: 0,
      countedPairs: 0,
      grandTotal: 0,
    };
    const table = buildPivotTable(emptyData, {
      rowFilter: '',
      colFilter: '',
      hideZero: true,
      sortBy: 'total_desc',
    });
    const html = renderToStaticMarkup(
      React.createElement(PivotTableView, {
        table,
        rowDim: emptyData.row,
        colDim: emptyData.col,
        selectedCell: null,
        onSelectCell: () => {},
      }),
    );
    expect(html).toContain('当前筛选条件下没有可透视的数据');
    expect(html).not.toContain('<table');
  });
});

describe('A3.7 透视矩阵瘦身：口径、时间轴与维度可用性', () => {
  it('metric=nodes 时格子取去重节点数，未返回时回落到配对数', () => {
    const data = samplePivotData();
    data.cells[0] = { ...data.cells[0], nodes: 3 };
    const t = buildPivotTable(data, { rowFilter: '', colFilter: '', hideZero: false, sortBy: 'label_asc', metric: 'nodes' });
    expect(t.getCell('s1', 'document')).toBe(3);
    expect(t.getCell('s1', 'meeting_question')).toBe(1);
    const pairs = buildPivotTable(data, { rowFilter: '', colFilter: '', hideZero: false, sortBy: 'label_asc', metric: 'pairs' });
    expect(pairs.getCell('s1', 'document')).toBe(4);
  });

  it('时间轴恒按时间先后排序：更早在前、未来日期在后，不受合计排序影响', () => {
    const data: KnowledgePivotData = {
      ...samplePivotData(),
      col: 'month',
      cols: [
        { id: '2026-11', label: '2026-11', total: 1 },
        { id: PIVOT_FUTURE_BUCKET, label: '未来日期（异常）', total: 1 },
        { id: '2026-02', label: '2026-02', total: 9 },
        { id: PIVOT_EARLIER_BUCKET, label: '更早', total: 2 },
      ],
      cells: [
        { row: 's1', col: '2026-11', count: 1 },
        { row: 's1', col: PIVOT_FUTURE_BUCKET, count: 1 },
        { row: 's1', col: '2026-02', count: 9 },
        { row: 's1', col: PIVOT_EARLIER_BUCKET, count: 2 },
      ],
    };
    const t = buildPivotTable(data, { rowFilter: '', colFilter: '', hideZero: true, sortBy: 'total_desc' });
    expect(t.cols.map((c) => c.id)).toEqual([PIVOT_EARLIER_BUCKET, '2026-02', '2026-11', PIVOT_FUTURE_BUCKET]);
  });

  it('维度可用性：0 个值为空、1 个值无区分度、缺覆盖度为未知', () => {
    expect(dimensionAvailability(undefined)).toBe('unknown');
    expect(dimensionAvailability({ values: 0, pairs: 0 })).toBe('empty');
    expect(dimensionAvailability({ values: 1, pairs: 40 })).toBe('single');
    expect(dimensionAvailability({ values: 3, pairs: 40 })).toBe('ok');
  });

  it('默认行列是第一个普通预设，预设不再引用已知为空的维度', () => {
    const first = PIVOT_PRESETS.find((p) => p.mode === 'pivot');
    expect(first).toMatchObject({ row: DEFAULT_PIVOT_AXES.row, col: DEFAULT_PIVOT_AXES.col });
    const empty = new Set(['people', 'projects', 'city', 'groupTag', 'pinned', 'confidential', 'domain']);
    for (const p of PIVOT_PRESETS) {
      if (p.mode !== 'pivot') continue;
      expect(empty.has(p.row) || empty.has(p.col)).toBe(false);
    }
  });
});
