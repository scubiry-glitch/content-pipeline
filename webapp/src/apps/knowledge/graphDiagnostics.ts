// webapp/src/apps/knowledge/graphDiagnostics.ts
// 图谱页信噪比：行内信号裁剪与异常行判定（纯函数，无渲染依赖）
import { DIAGNOSTIC_BY_KEY, type DiagnosticFlag, type GraphLineSummary, type KnowledgeGraphData } from './graphModel';

/** 行内只保留异常档诊断；其余档位（机会 / 状态）在筛选条里看 */
export const INLINE_FLAGS: readonly DiagnosticFlag[] = ['dirty', 'split_review'];

/** 故事线行内可见的诊断标志（保持原顺序） */
export function inlineFlags(line: Pick<GraphLineSummary, 'flags'>): DiagnosticFlag[] {
  return line.flags.filter((f) => INLINE_FLAGS.includes(f));
}

/** 异常行：命中需要处理组任一诊断 */
export function isAbnormalLine(line: Pick<GraphLineSummary, 'flags'>): boolean {
  return inlineFlags(line).length > 0;
}

export type DiagnosticGroupKey = 'attention' | 'opportunity' | 'status';

export interface DiagnosticChip {
  key: DiagnosticFlag;
  label: string;
  description: string;
  tone: 'info' | 'ok' | 'muted' | 'warn' | 'accent';
  count: number;
}

export interface DiagnosticGroup {
  key: DiagnosticGroupKey;
  label: string;
  chips: DiagnosticChip[];
}

export interface DiagnosticGroups {
  /** 需要处理：脏归属 / 疑似分裂，仅 count>0 出现，永远排最前 */
  attention: DiagnosticGroup;
  /** 机会：强候选 / 可升级 OKR */
  opportunity: DiagnosticGroup;
  /** 状态：新芽 / 活跃 / 稳定 / 已归档（默认折叠为单 chip） */
  status: DiagnosticGroup;
  /** 折叠 chip 文案，如「状态（新芽 3 · 活跃 8 · 稳定 6 · 归档 3）」 */
  statusSummary: string;
}

const ATTENTION_KEYS: readonly DiagnosticFlag[] = ['dirty', 'split_review'];
const OPPORTUNITY_KEYS: readonly DiagnosticFlag[] = ['anchor_candidate', 'okr_candidate'];
const STATUS_KEYS: readonly DiagnosticFlag[] = ['new', 'active', 'stable', 'archived'];
/** 折叠 chip 用短标签（展开后仍用原 chips 的完整标签） */
const STATUS_SHORT_LABELS: Partial<Record<DiagnosticFlag, string>> = { archived: '归档' };

/** 把八类诊断收成三组：需要处理（仅非零）/ 机会 / 状态 */
export function groupDiagnostics(graph: Pick<KnowledgeGraphData, 'diagnostics'>): DiagnosticGroups {
  const chip = (key: DiagnosticFlag): DiagnosticChip => {
    const def = DIAGNOSTIC_BY_KEY[key];
    const raw = Number(graph.diagnostics[key] ?? 0);
    return {
      key,
      label: def.label,
      description: def.description,
      tone: def.tone,
      count: Number.isFinite(raw) ? Math.max(0, raw) : 0,
    };
  };
  const attention = ATTENTION_KEYS.map(chip).filter((c) => c.count > 0);
  const opportunity = OPPORTUNITY_KEYS.map(chip);
  const status = STATUS_KEYS.map(chip);
  return {
    attention: { key: 'attention', label: '需要处理', chips: attention },
    opportunity: { key: 'opportunity', label: '机会', chips: opportunity },
    status: { key: 'status', label: '状态', chips: status },
    statusSummary: `状态（${status.map((c) => `${STATUS_SHORT_LABELS[c.key] ?? c.label} ${c.count}`).join(' · ')}）`,
  };
}
