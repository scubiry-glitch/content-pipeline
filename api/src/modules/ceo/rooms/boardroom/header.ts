// Boardroom · 页头（G-B5）
// 页头只显示一个「前瞻占比」徽标。原来为它调 /dashboard 全量，白算状态计数、
// 董事分组、承诺聚合与范围回显；查询失败还直接冒泡，页头静默不显示。

import type { CeoEngineDeps } from '../../types.js';
import { computeForwardPctDetail } from './aggregator.js';

export interface BoardroomHeader {
  question: string;
  metric: { label: string; value: string; delta: string };
  forwardPct: number | null;
  /** ok = 有简报算出来了；empty = 没有简报；failed = 查询失败（两者不可混同） */
  state: 'ok' | 'empty' | 'failed';
  /** 供 ViewMeta 判陈旧；取最近一份简报的 updated_at */
  generatedAt: string | null;
  degraded: boolean;
  error?: string;
}

/**
 * 页头唯一需要的数字：最近一份简报的前瞻章节占比。
 * 比 getBoardroomDashboard 少发 3–4 条查询，且把「没有简报」与「查不到」分开。
 */
export async function getBoardroomHeader(
  deps: CeoEngineDeps,
  workspaceId: string | null,
  scopeIds?: string[],
): Promise<BoardroomHeader> {
  const ids = scopeIds && scopeIds.length > 0 ? scopeIds : undefined;
  let forwardPct: number | null = null;
  let state: BoardroomHeader['state'] = 'ok';
  let generatedAt: string | null = null;
  let error: string | undefined;

  try {
    // 一条查询同时回答「有没有简报」和「前瞻占比」：没有简报 → empty（无基线），
    // 有简报但没标前瞻章节 → ok 且 0%（真的全是回顾）。两者不能混成 0%。
    const detail = await computeForwardPctDetail(deps, workspaceId, ids);
    if (!detail.hasBrief) state = 'empty';
    forwardPct = detail.pct;
    generatedAt = detail.updatedAt;
  } catch (e) {
    state = 'failed';
    forwardPct = null;
    error = e instanceof Error ? e.message : String(e);
  }

  const metric =
    state === 'ok' && forwardPct !== null
      ? { label: '前瞻占比', value: `${(forwardPct * 100).toFixed(0)}%`, delta: '本季' }
      : state === 'empty'
        ? { label: '前瞻占比', value: '—', delta: '暂无简报，无基线' }
        : { label: '前瞻占比', value: '—', delta: '查询失败，数字不可用' };

  return {
    question: '下次董事会我要带什么?',
    metric,
    forwardPct,
    state,
    generatedAt,
    degraded: state === 'failed',
    ...(error ? { error } : {}),
  };
}