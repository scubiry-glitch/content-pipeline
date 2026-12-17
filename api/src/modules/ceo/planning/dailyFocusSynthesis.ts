// api/src/modules/ceo/planning/dailyFocusSynthesis.ts
// A5.3 每日焦点方法升级：逐个生成再汇总、模型失败时规则兜底并标低置信度、版本化输出格式（ceo.daily_focus.v2）
import type { ViewMeta } from '../../../kernel/contracts/index.js';
import type { ConfidentialityLevel, DailyFocusItem, PlanningBundle } from './types.js';

export const DAILY_FOCUS_SCHEMA_VERSION = 'ceo.daily_focus.v2' as const;

export type FocusConfidence = 'high' | 'medium' | 'low';
export type SynthesisMethod = 'llm' | 'rule' | 'rule_fallback';

export interface SynthesizedFocusItem {
  id: string;
  rank: number;
  sourceKey: string;
  priority: DailyFocusItem['priority'];
  category: DailyFocusItem['category'];
  title: string;
  brief: string;
  nextStep: string;
  confidentiality: ConfidentialityLevel;
  basisChanged: boolean;
  method: SynthesisMethod;
  confidence: FocusConfidence;
  fallbackReason: string | null;
}

export interface DailyFocusReportV2 {
  schemaVersion: typeof DAILY_FOCUS_SCHEMA_VERSION;
  version: 2;
  generatedAt: string;
  memberHash: string;
  highestConfidentiality: ConfidentialityLevel;
  headline: string;
  topActions: string[];
  overallConfidence: FocusConfidence;
  rollupMethod: SynthesisMethod;
  itemCount: number;
  llmCount: number;
  fallbackCount: number;
  items: (SynthesizedFocusItem & {
    references: Pick<DailyFocusItem['dependencies'][number], 'type' | 'id' | 'meetingId'>[];
  })[];
  meta: ViewMeta;
}

export interface DailyFocusSynthesizerOptions {
  /** 单条焦点生成器（逐个生成；抛出异常或返回空则自动走规则兜底并标 low 置信度） */
  itemSynthesizer?: (item: DailyFocusItem) => Promise<{
    brief: string;
    nextStep: string;
    confidence?: FocusConfidence;
  }>;
  /** 全局汇总器（在逐条生成之后再汇总；失败则走规则汇总并降级置信度） */
  rollupSynthesizer?: (items: SynthesizedFocusItem[]) => Promise<{
    headline: string;
    topActions?: string[];
  }>;
}

function ruleSynthesizeItem(
  item: DailyFocusItem,
  method: 'rule' | 'rule_fallback',
  fallbackReason: string | null,
): SynthesizedFocusItem {
  const briefParts = [`[${item.priority}] ${item.title}`];
  if (item.rationale) briefParts.push(item.rationale);
  if (item.basisChanged) briefParts.push('（前置依据已变化，建议先复核原文）');
  return {
    id: item.id,
    rank: item.rank,
    sourceKey: item.sourceKey,
    priority: item.priority,
    category: item.category,
    title: item.title,
    brief: briefParts.join(' · '),
    nextStep: item.actionHint || '确认负责人与明确截止日',
    confidentiality: item.confidentiality,
    basisChanged: item.basisChanged,
    method,
    confidence: method === 'rule_fallback' ? 'low' : item.basisChanged ? 'medium' : 'medium',
    fallbackReason,
  };
}

function ruleRollup(items: SynthesizedFocusItem[]): { headline: string; topActions: string[] } {
  if (items.length === 0) {
    return { headline: '今日账本无高优阻塞焦点，可按既定周计划推进。', topActions: [] };
  }
  const p0Count = items.filter((i) => i.priority === 'P0').length;
  const lead = items[0];
  const headline =
    p0Count > 0
      ? `今日共 ${items.length} 条焦点（含 ${p0Count} 项 P0），首要推进「${lead.title}」。`
      : `今日共 ${items.length} 条焦点，建议优先处理「${lead.title}」。`;
  return {
    headline,
    topActions: items.slice(0, 3).map((i) => `[${i.priority}] ${i.nextStep}`),
  };
}

function clampConfidence(v: string | undefined): FocusConfidence {
  if (v === 'high' || v === 'medium' || v === 'low') return v;
  return 'medium';
}

/**
 * 逐个生成再汇总的每日焦点报告（v2 版本化格式）：
 * - 先逐条生成（支持注入 LLM；任何异常均自动规则兜底并标 confidence='low'）
 * - 再基于逐条结果汇总 headline 与 topActions（汇总失败同样规则兜底并降级）
 */
export async function synthesizeDailyFocusReport(
  bundle: PlanningBundle,
  opts: DailyFocusSynthesizerOptions = {},
): Promise<DailyFocusReportV2> {
  const items: SynthesizedFocusItem[] = [];

  // Step 1: 逐个生成
  for (const raw of bundle.dailyFocus) {
    if (!opts.itemSynthesizer) {
      items.push(ruleSynthesizeItem(raw, 'rule', null));
      continue;
    }
    try {
      const out = await opts.itemSynthesizer(raw);
      const brief = String(out?.brief ?? '').trim();
      const nextStep = String(out?.nextStep ?? '').trim();
      if (!brief || !nextStep) {
        throw new Error('Empty model synthesis output');
      }
      items.push({
        id: raw.id,
        rank: raw.rank,
        sourceKey: raw.sourceKey,
        priority: raw.priority,
        category: raw.category,
        title: raw.title,
        brief,
        nextStep,
        confidentiality: raw.confidentiality,
        basisChanged: raw.basisChanged,
        method: 'llm',
        confidence: clampConfidence(out.confidence),
        fallbackReason: null,
      });
    } catch (err: any) {
      items.push(ruleSynthesizeItem(raw, 'rule_fallback', err?.message ?? String(err)));
    }
  }

  // Step 2: 再汇总
  let headline: string;
  let topActions: string[];
  let rollupMethod: SynthesisMethod;

  if (!opts.rollupSynthesizer) {
    const r = ruleRollup(items);
    headline = r.headline;
    topActions = r.topActions;
    rollupMethod = 'rule';
  } else {
    try {
      const r = await opts.rollupSynthesizer(items);
      const h = String(r?.headline ?? '').trim();
      if (!h) throw new Error('Empty rollup headline');
      headline = h;
      topActions = Array.isArray(r.topActions) && r.topActions.length
        ? r.topActions.map((a) => String(a).trim()).filter(Boolean)
        : items.slice(0, 3).map((i) => i.nextStep);
      rollupMethod = 'llm';
    } catch {
      const r = ruleRollup(items);
      headline = r.headline;
      topActions = r.topActions;
      rollupMethod = 'rule_fallback';
    }
  }

  const llmCount = items.filter((i) => i.method === 'llm').length;
  const fallbackCount = items.filter((i) => i.method === 'rule_fallback').length;

  let overallConfidence: FocusConfidence;
  if (items.length === 0) {
    overallConfidence = 'medium';
  } else if (fallbackCount === items.length || rollupMethod === 'rule_fallback') {
    overallConfidence = 'low';
  } else if (fallbackCount > 0 || items.some((i) => i.confidence === 'low')) {
    overallConfidence = 'medium';
  } else if (llmCount === items.length && items.every((i) => i.confidence === 'high')) {
    overallConfidence = 'high';
  } else {
    overallConfidence = 'medium';
  }

  return {
    schemaVersion: DAILY_FOCUS_SCHEMA_VERSION,
    version: 2,
    generatedAt: bundle.generatedAt,
    memberHash: bundle.memberHash,
    highestConfidentiality: bundle.highestConfidentiality,
    headline,
    topActions,
    overallConfidence,
    rollupMethod,
    itemCount: items.length,
    llmCount,
    fallbackCount,
    // Resolve references only after synthesis so the rollup receives no additional identifiers.
    items: items.map((item, index) => ({
      ...item,
      references: [...new Map((bundle.dailyFocus[index].dependencies ?? []).map(({ type, id, meetingId }) =>
        [type + ':' + id, { type, id, meetingId }] as const)).values()],
    })),
    meta: bundle.meta,
  };
}
