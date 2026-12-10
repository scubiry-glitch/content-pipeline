// webapp/src/apps/knowledge/pivotModel.ts
// App 2 知识透视矩阵纯计算模型（ADR-006 A3.2）
// 维度清单与后端 api/src/modules/content-library/views/pivot.ts 1:1 对齐。

export const PIVOT_DIMENSIONS = [
  'domain',
  'subject',
  'topic',
  'storyline',
  'nodeType',
  'signalTier',
  'month',
  'quarter',
  'people',
  'projects',
  'knowledge',
  'program',
  'party',
  'city',
  'groupTag',
  'confidential',
  'pinned',
] as const;

export type PivotDimension = (typeof PIVOT_DIMENSIONS)[number];
export type KnowledgeSourceKind = 'document' | 'meeting_question' | 'discussion' | 'meeting_signal';

export interface PivotDimensionMeta {
  key: PivotDimension;
  label: string;
  group: '骨架' | '三轴概念' | '来源与质量' | '时间' | '分面';
}

export const PIVOT_DIMENSION_LIST: readonly PivotDimensionMeta[] = [
  { key: 'domain', label: '领域', group: '骨架' },
  { key: 'subject', label: '主体', group: '骨架' },
  { key: 'topic', label: '议题概念', group: '骨架' },
  { key: 'storyline', label: '故事线', group: '骨架' },
  { key: 'people', label: '人物轴', group: '三轴概念' },
  { key: 'projects', label: '项目轴', group: '三轴概念' },
  { key: 'knowledge', label: '知识轴', group: '三轴概念' },
  { key: 'nodeType', label: '来源类型', group: '来源与质量' },
  { key: 'signalTier', label: '信号层级', group: '来源与质量' },
  { key: 'confidential', label: '密级', group: '来源与质量' },
  { key: 'pinned', label: '关键标记', group: '来源与质量' },
  { key: 'month', label: '月份', group: '时间' },
  { key: 'quarter', label: '季度', group: '时间' },
  { key: 'program', label: '项目分面', group: '分面' },
  { key: 'party', label: '相关方', group: '分面' },
  { key: 'city', label: '城市', group: '分面' },
  { key: 'groupTag', label: '来源群组', group: '分面' },
];

export const PIVOT_DIMENSION_LABELS: Record<PivotDimension, string> = Object.fromEntries(
  PIVOT_DIMENSION_LIST.map((d) => [d.key, d.label]),
) as Record<PivotDimension, string>;

export type PivotPreset =
  | {
      id: string;
      label: string;
      description: string;
      mode: 'pivot';
      row: PivotDimension;
      col: PivotDimension;
    }
  | {
      id: 'capability-matrix';
      label: string;
      description: string;
      mode: 'capability';
    };

export const PIVOT_PRESETS: readonly PivotPreset[] = [
  {
    id: 'subject-nodeType',
    label: '主体 × 来源类型',
    description: '各主体下文档、会议问题与群讨论的证据分布',
    mode: 'pivot',
    row: 'subject',
    col: 'nodeType',
  },
  {
    id: 'domain-month',
    label: '领域 × 月份',
    description: '各业务领域按月的知识沉淀节奏',
    mode: 'pivot',
    row: 'domain',
    col: 'month',
  },
  {
    id: 'knowledge-projects',
    label: '知识轴 × 项目轴',
    description: '三轴交叉：知识概念在项目上的覆盖热力',
    mode: 'pivot',
    row: 'knowledge',
    col: 'projects',
  },
  {
    id: 'subject-signalTier',
    label: '主体 × 信号层级',
    description: '各主体的高 / 中 / 低信号占比',
    mode: 'pivot',
    row: 'subject',
    col: 'signalTier',
  },
  {
    id: 'domain-confidential',
    label: '领域 × 密级',
    description: '公开 / 内部 / 商密材料按领域分布',
    mode: 'pivot',
    row: 'domain',
    col: 'confidential',
  },
  {
    id: 'capability-matrix',
    label: '能力 × 项目矩阵',
    description: '预设视图：领域能力与会议/文档项目空洞分析',
    mode: 'capability',
  },
];

export interface PivotAxisTotal {
  id: string;
  label: string;
  total: number;
}

export interface PivotCell {
  row: string;
  col: string;
  count: number;
}

export interface KnowledgePivotData {
  row: PivotDimension;
  col: PivotDimension;
  dimensions: readonly PivotDimension[];
  rows: PivotAxisTotal[];
  cols: PivotAxisTotal[];
  cells: PivotCell[];
  pairCount: number;
  countedPairs: number;
  grandTotal: number;
}

export interface PivotFilterState {
  rowFilter: string;
  colFilter: string;
  hideZero: boolean;
  sortBy: 'total_desc' | 'label_asc';
}

export interface ComputedPivotTable {
  rows: Array<{ id: string; label: string; displayLabel: string; total: number }>;
  cols: Array<{ id: string; label: string; displayLabel: string; total: number }>;
  getCell: (rowId: string, colId: string) => number;
  grandTotal: number;
  maxCell: number;
  nonZeroCells: number;
  totalCells: number;
}

const ENUM_LABELS: Partial<Record<PivotDimension, Record<string, string>>> = {
  nodeType: {
    document: '文档',
    meeting_question: '会议问题',
    discussion: '群讨论',
    meeting_signal: '会议信号',
  },
  signalTier: {
    high: '高信号',
    mid: '中信号',
    medium: '中信号',
    low: '低信号',
  },
  confidential: {
    public: '公开',
    internal: '内部',
    secret: '商密',
  },
  pinned: {
    pinned: '关键节点',
    ordinary: '普通节点',
  },
};

export function formatPivotCellLabel(dim: PivotDimension, rawLabel: string): string {
  const mapped = ENUM_LABELS[dim]?.[rawLabel];
  return mapped ?? rawLabel;
}

export function isPivotDimension(v: string | null | undefined): v is PivotDimension {
  return Boolean(v && (PIVOT_DIMENSIONS as readonly string[]).includes(v));
}

export function swapAxes(row: PivotDimension, col: PivotDimension): { row: PivotDimension; col: PivotDimension } {
  return { row: col, col: row };
}

/**
 * 基于后端 /api/v1/knowledge/pivot 返回的数据，按前端筛选 / 隐藏 0 / 排序生成一致的渲染表。
 * 当无筛选时，每行合计、每列合计与总计严格等于后端接口返回的数字。
 */
export function buildPivotTable(data: KnowledgePivotData, filter: PivotFilterState): ComputedPivotTable {
  const cellMap = new Map<string, number>();
  for (const c of data.cells) {
    cellMap.set(`${c.row}\u0000${c.col}`, c.count);
  }
  const getCell = (rowId: string, colId: string) => cellMap.get(`${rowId}\u0000${colId}`) ?? 0;

  const rowKw = filter.rowFilter.trim().toLowerCase();
  const colKw = filter.colFilter.trim().toLowerCase();

  const matches = (dim: PivotDimension, item: PivotAxisTotal, kw: string) => {
    if (!kw) return true;
    const display = formatPivotCellLabel(dim, item.label).toLowerCase();
    return (
      item.label.toLowerCase().includes(kw) ||
      display.includes(kw) ||
      item.id.toLowerCase().includes(kw)
    );
  };

  let candidateRows = data.rows.filter((r) => matches(data.row, r, rowKw));
  let candidateCols = data.cols.filter((c) => matches(data.col, c, colKw));

  const sumRow = (rowId: string, cols: PivotAxisTotal[]) =>
    cols.reduce((acc, c) => acc + getCell(rowId, c.id), 0);
  const sumCol = (colId: string, rows: PivotAxisTotal[]) =>
    rows.reduce((acc, r) => acc + getCell(r.id, colId), 0);

  // 两轮裁剪确保 hideZero 在行列交叉后无残留全 0 行或列
  if (filter.hideZero) {
    candidateRows = candidateRows.filter((r) => sumRow(r.id, candidateCols) > 0);
    candidateCols = candidateCols.filter((c) => sumCol(c.id, candidateRows) > 0);
    candidateRows = candidateRows.filter((r) => sumRow(r.id, candidateCols) > 0);
  }

  const cmp = (
    a: { displayLabel: string; id: string; total: number },
    b: { displayLabel: string; id: string; total: number },
  ) => {
    if (filter.sortBy === 'total_desc' && b.total !== a.total) return b.total - a.total;
    return a.displayLabel.localeCompare(b.displayLabel, 'zh') || a.id.localeCompare(b.id);
  };

  const rows = candidateRows
    .map((r) => ({
      id: r.id,
      label: r.label,
      displayLabel: formatPivotCellLabel(data.row, r.label),
      total: sumRow(r.id, candidateCols),
    }))
    .sort(cmp);

  const cols = candidateCols
    .map((c) => ({
      id: c.id,
      label: c.label,
      displayLabel: formatPivotCellLabel(data.col, c.label),
      total: sumCol(c.id, candidateRows),
    }))
    .sort(cmp);

  let grandTotal = 0;
  let maxCell = 0;
  let nonZeroCells = 0;
  for (const r of rows) {
    for (const c of cols) {
      const v = getCell(r.id, c.id);
      grandTotal += v;
      if (v > maxCell) maxCell = v;
      if (v > 0) nonZeroCells++;
    }
  }

  return {
    rows,
    cols,
    getCell,
    grandTotal,
    maxCell,
    nonZeroCells,
    totalCells: rows.length * cols.length,
  };
}
