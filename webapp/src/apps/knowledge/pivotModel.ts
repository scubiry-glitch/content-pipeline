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
  'signalType',
  'lineStatus',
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
  { key: 'signalType', label: '信号类型', group: '来源与质量' },
  { key: 'lineStatus', label: '线状态', group: '来源与质量' },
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

// 预设只保留在真实数据上有内容的组合（2026-12-11 实测 Default 工作区）；空维度组合已下线。
export const PIVOT_PRESETS: readonly PivotPreset[] = [
  {
    id: 'storyline-signalType',
    label: '故事线 × 信号类型',
    description: '每条线里决议、承诺、假设、张力等会议信号的构成',
    mode: 'pivot',
    row: 'storyline',
    col: 'signalType',
  },
  {
    id: 'storyline-month',
    label: '故事线 × 月份',
    description: '各条线近 12 个月的证据节奏，看哪条线在升温、哪条在冷却',
    mode: 'pivot',
    row: 'storyline',
    col: 'month',
  },
  {
    id: 'knowledge-month',
    label: '知识轴 × 月份',
    description: '知识概念（含 OKR 目标分组）按月的投入变化',
    mode: 'pivot',
    row: 'knowledge',
    col: 'month',
  },
  {
    id: 'subject-signalType',
    label: '主体 × 信号类型',
    description: '各主体沉淀了多少决议、承诺与待检验的假设',
    mode: 'pivot',
    row: 'subject',
    col: 'signalType',
  },
  {
    id: 'party-storyline',
    label: '相关方 × 故事线',
    description: '文档里提到的相关方分别出现在哪些线上（只覆盖文档）',
    mode: 'pivot',
    row: 'party',
    col: 'storyline',
  },
  {
    id: 'lineStatus-nodeType',
    label: '线状态 × 来源类型',
    description: '活跃、稳定、待清理等各状态的线由哪些来源支撑',
    mode: 'pivot',
    row: 'lineStatus',
    col: 'nodeType',
  },
  {
    id: 'capability-matrix',
    label: '能力 × 项目矩阵',
    description: '预设视图：领域能力与会议/文档项目空洞分析',
    mode: 'capability',
  },
];

/** 页面默认打开的行列（第一个普通预设）。 */
export const DEFAULT_PIVOT_AXES = { row: 'storyline', col: 'signalType' } as const satisfies {
  row: PivotDimension;
  col: PivotDimension;
};

export interface PivotAxisTotal {
  id: string;
  label: string;
  total: number;
  /** 去重后的来源节点数（A3.7 起接口返回） */
  nodes?: number;
}

export interface PivotSample {
  id: string;
  kind: KnowledgeSourceKind;
  title: string;
  at: string | null;
}

export interface PivotCell {
  row: string;
  col: string;
  /** 线–来源配对数 */
  count: number;
  /** 去重后的来源节点数 */
  nodes?: number;
  /** 按时间倒序的少量证据样本，供下钻 */
  samples?: PivotSample[];
}

export interface PivotDimensionCoverage {
  values: number;
  pairs: number;
}

/** 时间维度兜底桶，与后端 EARLIER_BUCKET / FUTURE_BUCKET 一致。 */
export const PIVOT_EARLIER_BUCKET = '~earlier';
export const PIVOT_FUTURE_BUCKET = '~future';

export function isTimeDimension(dim: PivotDimension): boolean {
  return dim === 'month' || dim === 'quarter';
}

/** 维度在当前证据池里是否可用：0 个值不可选，1 个值能选但没有区分度。 */
export function dimensionAvailability(
  coverage: PivotDimensionCoverage | undefined,
): 'unknown' | 'empty' | 'single' | 'ok' {
  if (!coverage) return 'unknown';
  if (coverage.values === 0) return 'empty';
  if (coverage.values === 1) return 'single';
  return 'ok';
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
  /** 有行列取值的去重来源节点数 */
  nodeCount?: number;
  /** 当前证据池里没挂到任何故事线的材料数（不进本表） */
  unroutedNodes?: number;
  /** 时间维度展开的月数，0 为全部展开 */
  months?: number;
  coverage?: Partial<Record<PivotDimension, PivotDimensionCoverage>>;
}

export type PivotMetric = 'nodes' | 'pairs';

export interface PivotFilterState {
  rowFilter: string;
  colFilter: string;
  hideZero: boolean;
  sortBy: 'total_desc' | 'label_asc';
  /** 格子口径：去重节点（默认）或线–来源配对；接口未返回节点数时回落到配对 */
  metric?: PivotMetric;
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
  const metric = filter.metric ?? 'pairs';
  for (const c of data.cells) {
    cellMap.set(`${c.row}\u0000${c.col}`, metric === 'nodes' ? (c.nodes ?? c.count) : c.count);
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

  // 时间轴恒按时间先后排：更早在最前，未来日期（异常）在最后。
  const timeRank = (id: string) => (id === PIVOT_EARLIER_BUCKET ? -1 : id === PIVOT_FUTURE_BUCKET ? 1 : 0);
  const chrono = (a: { id: string }, b: { id: string }) => timeRank(a.id) - timeRank(b.id) || a.id.localeCompare(b.id);

  const rows = candidateRows
    .map((r) => ({
      id: r.id,
      label: r.label,
      displayLabel: formatPivotCellLabel(data.row, r.label),
      total: sumRow(r.id, candidateCols),
    }))
    .sort(isTimeDimension(data.row) ? chrono : cmp);

  const cols = candidateCols
    .map((c) => ({
      id: c.id,
      label: c.label,
      displayLabel: formatPivotCellLabel(data.col, c.label),
      total: sumCol(c.id, candidateRows),
    }))
    .sort(isTimeDimension(data.col) ? chrono : cmp);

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
