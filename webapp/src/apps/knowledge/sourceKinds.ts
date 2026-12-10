import type { KnowledgeSourceKind } from './pivotModel';

/** 知识库里全部成员来源类型；新增类型时只改这里，再由各处的 Record<KnowledgeSourceKind, …> 类型检查兜底。 */
export const SOURCE_KINDS: readonly KnowledgeSourceKind[] = ['document', 'meeting_question', 'discussion', 'meeting_signal'];

export function isSourceKind(value: unknown): value is KnowledgeSourceKind {
  return typeof value === 'string' && (SOURCE_KINDS as readonly string[]).includes(value);
}

/** 会议信号的子类型名称（与服务端 storylines/signals.ts 的 SIGNAL_TYPE_LABEL 保持一致）。 */
export const SIGNAL_TYPE_LABEL: Record<string, string> = {
  decision: '决议',
  assumption: '假设',
  tension: '张力',
  judgment: '可复用判断',
  commitment: '承诺',
  counterfactual: '反事实',
};

export const SOURCE_KIND_LABEL: Record<KnowledgeSourceKind, string> = {
  document: '文档',
  meeting_question: '会议问题',
  discussion: '群讨论',
  meeting_signal: '会议信号',
};

/** 成员类型名称；会议信号尽量显示子类型（决议 / 承诺…），没有子类型时显示「会议信号」。 */
export function sourceKindLabel(kind: string, signalType?: string | null): string {
  if (kind === 'meeting_signal') return (signalType && SIGNAL_TYPE_LABEL[signalType]) || SOURCE_KIND_LABEL.meeting_signal;
  return SOURCE_KIND_LABEL[kind as KnowledgeSourceKind] ?? kind;
}
