// webapp/src/apps/knowledge/graphDiagnostics.ts
// 图谱页信噪比：行内信号裁剪与异常行判定（纯函数，无渲染依赖）
import type { DiagnosticFlag, GraphLineSummary } from './graphModel';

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
