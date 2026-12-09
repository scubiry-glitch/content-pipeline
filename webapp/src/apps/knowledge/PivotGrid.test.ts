// 透视矩阵热力分档与零格渲染测试（/kb/matrix 能力 × 项目）
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HEAT_ALPHA, HEAT_RANGES, PivotGrid, tierOf, type GridData } from './PivotGrid';

function sampleGrid(): GridData {
  return {
    rows: [
      { id: 'r1', label: '能力A' },
      { id: 'r2', label: '能力B' },
    ],
    cols: [
      { id: 'c1', label: '项目1' },
      { id: 'c2', label: '项目2' },
    ],
    cells: [
      { row: 'r1', col: 'c1', count: 12 },
      { row: 'r1', col: 'c2', count: 3 },
      { row: 'r2', col: 'c1', count: 7 },
    ],
  };
}

describe('热力分档 tierOf', () => {
  it('按 1–4 / 5–9 / 10+ 三档切分，零与负数为空格档', () => {
    expect(tierOf(0)).toBe(0);
    expect(tierOf(-3)).toBe(0);
    expect(tierOf(1)).toBe(1);
    expect(tierOf(4)).toBe(1);
    expect(tierOf(5)).toBe(2);
    expect(tierOf(9)).toBe(2);
    expect(tierOf(10)).toBe(3);
    expect(tierOf(99)).toBe(3);
  });

  it('三档透明度常量与图例区间一一对应', () => {
    expect([...HEAT_ALPHA]).toEqual([0, 0.07, 0.16, 0.28]);
    expect([...HEAT_RANGES]).toEqual(['1–4', '5–9', '10+']);
  });
});

describe('PivotGrid 热力渲染', () => {
  it('非零格按档上底色，仅 10+ 档加粗，零格渲染为淡色破折号', () => {
    const html = renderToStaticMarkup(
      React.createElement(PivotGrid, {
        data: sampleGrid(),
        rowLabel: '能力',
        colLabel: '项目',
        filters: { row: '', col: '' },
        hideZero: true,
      }),
    );

    expect(html).toContain('rgba(194, 94, 59, 0.28)');
    expect(html).toContain('rgba(194, 94, 59, 0.16)');
    expect(html).toContain('rgba(194, 94, 59, 0.07)');
    // 仅 10+ 档加粗
    expect(html.match(/font-weight:700/g)).toHaveLength(1);
    expect(html.match(/font-weight:400/g)).toHaveLength(2);
    // 零格（能力B × 项目2）为淡色破折号，不上底色
    expect(html).toContain('—');
    expect(html).toContain('var(--kb-ink-4, #9ca3af)');
  });

  it('表格下方给出三档图例', () => {
    const html = renderToStaticMarkup(
      React.createElement(PivotGrid, {
        data: sampleGrid(),
        rowLabel: '能力',
        colLabel: '项目',
        filters: { row: '', col: '' },
        hideZero: true,
      }),
    );

    expect(html).toContain('热力图例');
    expect(html).toContain('1–4');
    expect(html).toContain('5–9');
    expect(html).toContain('10+');
  });

  it('机制说明收进格子 title', () => {
    const html = renderToStaticMarkup(
      React.createElement(PivotGrid, {
        data: sampleGrid(),
        rowLabel: '能力',
        colLabel: '项目',
        filters: { row: '', col: '' },
        hideZero: true,
        cellHint: '点选格子可查看文档。',
      }),
    );

    expect(html).toContain('title="点选格子可查看文档。"');
  });
});
