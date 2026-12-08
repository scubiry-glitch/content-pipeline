// qc/dimensions.ts — pipelineQC 的维度定义与评分（纯函数，ADR-006 P5.4）
//
// 每个维度把原始计数换成一个比值或数值，再按阈值评成 0–100 分和 ok / warn / fail / na：
//   - higher：越高越好（value ≥ ok → ok；≥ warn → warn；否则 fail）
//   - lower ：越低越好（value ≤ ok → ok；≤ warn → warn；否则 fail）
//   - 分母为 0 / 没有数据 → na（不计入总分）
// 分数：在 ok 处 100 分、warn 处 60 分，两段线性；越界截断到 [0,100]。完全确定，不调用 LLM。

export type QcStatus = 'ok' | 'warn' | 'fail' | 'na';
export type QcDirection = 'higher' | 'lower';

export interface QcRaw {
  num?: number;
  den?: number;
  value?: number | null;
}

export interface QcDimension {
  key: string;
  label: string;
  app: 'app1' | 'app2' | 'app3';
  direction: QcDirection;
  ok: number;
  warn: number;
  unit: 'ratio' | 'hours' | 'count';
  /** Count metrics report the numerator but score its share of the eligible population. */
  scoreUnit?: 'ratio';
  describe: string;
}

export interface QcResult {
  key: string;
  label: string;
  app: 'app1' | 'app2' | 'app3';
  value: number | null;
  score: number | null;
  status: QcStatus;
  raw: QcRaw;
}

export const QC_DIMENSIONS: readonly QcDimension[] = [
  { key: 'run_success', label: '运行成功率', app: 'app1', direction: 'higher', ok: 0.9, warn: 0.75, unit: 'ratio',
    describe: '近 30 天会议分析运行中 succeeded / (succeeded + failed)' },
  { key: 'freshness', label: '数据新鲜度', app: 'app1', direction: 'lower', ok: 48, warn: 168, unit: 'hours',
    describe: '距最近一次成功运行完成的小时数' },
  { key: 'relation_backlog', label: '关系复核积压', app: 'app1', direction: 'lower', ok: 0.05, warn: 0.15, unit: 'ratio',
    describe: '待确认（proposed）关系 / (active + proposed)' },
  { key: 'relation_evidence', label: '关系证据覆盖', app: 'app1', direction: 'higher', ok: 0.8, warn: 0.5, unit: 'ratio',
    describe: 'active 关系中带证据的比例' },
  { key: 'commitment_clarity', label: '承诺状态明确率', app: 'app1', direction: 'higher', ok: 0.9, warn: 0.7, unit: 'ratio',
    describe: 'active 承诺中状态可信的比例：已过截止日仍为 on_track 的不算明确（2026-12-08 起）' },
  { key: 'commitment_overdue', label: '承诺逾期率', app: 'app1', direction: 'lower', ok: 0.05, warn: 0.15, unit: 'ratio',
    describe: '未关闭且有截止日的承诺中，已过截止日的比例' },
  { key: 'commitment_unowned', label: '承诺无负责人', app: 'app1', direction: 'lower', ok: 0.1, warn: 0.25, unit: 'ratio',
    describe: '未关闭承诺中没有对上具体负责人（L0 未解析）的比例' },
  { key: 'mention_backlog', label: '人名待解析积压', app: 'app1', direction: 'lower', ok: 0.2, warn: 0.5, unit: 'ratio',
    describe: 'L0：未解析人名中，挂起超过 14 天仍待处理的比例' },
  { key: 'storyline_integrity', label: '故事线引用完整性', app: 'app2', direction: 'lower', ok: 0, warn: 0.02, unit: 'ratio',
    describe: '故事线会议成员中找不到对应会议的比例' },
  { key: 'document_structuring', label: '文档结构化覆盖', app: 'app2', direction: 'higher', ok: 0.6, warn: 0.3, unit: 'ratio',
    describe: '非会议文档中至少抽出 1 条现行事实的比例' },
  { key: 'singleton_storyline_ratio', label: '单点线占比', app: 'app2', direction: 'lower', ok: 0.2, warn: 0.4, unit: 'ratio',
    describe: '全工作区聚合视图中，仅含一份有效来源的线占比，排除能力锚点' },
  { key: 'qualified_storyline_count', label: '达标线数', app: 'app2', direction: 'higher', ok: 0.4, warn: 0.28, unit: 'count', scoreUnit: 'ratio',
    describe: '同时满足单一议题、证据厚度和信号强度的线数，按其占有效故事线的比例评分' },
  { key: 'ceo_room_freshness', label: 'CEO 房间新鲜度', app: 'app3', direction: 'lower', ok: 168, warn: 336, unit: 'hours',
    describe: '距 CEO 房间生成项最近一次成功的小时数；从未成功则从最早的过期标记算起' },
] as const;

function round(v: number, digits = 4): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

export function valueOf(raw: QcRaw): number | null {
  if (typeof raw.value === 'number' && Number.isFinite(raw.value)) return raw.value;
  if (raw.value === null) return null;
  if (typeof raw.den === 'number' && raw.den > 0 && typeof raw.num === 'number') return raw.num / raw.den;
  return null;
}

export function scoreValue(dim: Pick<QcDimension, 'direction' | 'ok' | 'warn'>, value: number | null): { score: number | null; status: QcStatus } {
  if (value === null || !Number.isFinite(value)) return { score: null, status: 'na' };
  // 统一换算成"越高越好"的坐标
  const s = dim.direction === 'higher' ? 1 : -1;
  const v = s * value;
  const ok = s * dim.ok;
  const warn = s * dim.warn;
  let score: number;
  if (v >= ok) score = 100;
  else if (ok === warn) score = 0;
  else if (v >= warn) score = 60 + 40 * ((v - warn) / (ok - warn));
  else {
    // warn 以下：按 warn→ok 的同一斜率继续下降
    score = 60 - 40 * ((warn - v) / Math.abs(ok - warn));
  }
  score = Math.max(0, Math.min(100, Math.round(score)));
  const status: QcStatus = v >= ok ? 'ok' : v >= warn ? 'warn' : 'fail';
  return { score, status };
}

export function evaluateDimension(dim: QcDimension, raw: QcRaw): QcResult {
  const measure = dim.scoreUnit === 'ratio' ? valueOf({ num: raw.num, den: raw.den }) : valueOf(raw);
  const value = dim.unit === 'count' && measure !== null ? raw.num ?? null : measure;
  const { score, status } = scoreValue(dim, measure);
  return { key: dim.key, label: dim.label, app: dim.app, value: value === null ? null : round(value), score, status, raw };
}

export interface QcCard {
  overall: number | null;
  status: QcStatus;
  dimensions: QcResult[];
}

/** 总分 = 有数据维度的平均分；总状态取最差（fail > warn > ok），全部 na 则 na。 */
export function buildCard(rawByKey: Record<string, QcRaw>): QcCard {
  const dimensions = QC_DIMENSIONS.map((d) => evaluateDimension(d, rawByKey[d.key] ?? {}));
  const scored = dimensions.filter((d) => d.score !== null);
  const overall = scored.length ? Math.round(scored.reduce((n, d) => n + (d.score ?? 0), 0) / scored.length) : null;
  const status: QcStatus = scored.length === 0 ? 'na'
    : dimensions.some((d) => d.status === 'fail') ? 'fail'
    : dimensions.some((d) => d.status === 'warn') ? 'warn' : 'ok';
  return { overall, status, dimensions };
}
