// CEO 房间 ViewMeta（ADR-006 P1.4 降级契约在房间层的落地）
//
// 房间接口的返回形状各不相同（52 个读接口），不逐个改形状；数据状态在两处统一给出：
//   - 房间级：GET /api/v1/ceo/rooms/freshness 的 rooms[room].meta（页头徽标读它）
//   - 标志 AI 功能级：六个房间「读最新诊断」接口返回 { …, meta }
// 判定：无数据 → empty；过期 / 生成时降级 / 查询失败 → degraded；否则 ok。
// source 固定 'unknown'：staged / legacy 是会议 L3 视图的概念，CEO L4 产物不区分。

import type { ViewMeta } from '../../../kernel/contracts/index.js';
import type { RoomFreshness } from './freshness.js';

const DAY_MS = 86_400_000;

type RoomFreshnessCore = Pick<RoomFreshness, 'asOf' | 'stale'>;

export function roomViewMeta(f: RoomFreshnessCore, queryDegraded: boolean): ViewMeta {
  if (queryDegraded) return { source: 'unknown', freshness: f.asOf, display_state: 'degraded' };
  if (!f.asOf) return { source: 'unknown', freshness: null, display_state: 'empty' };
  return { source: 'unknown', freshness: f.asOf, display_state: f.stale ? 'degraded' : 'ok' };
}

export interface SignaturePayloadLike {
  generatedAt?: string | null;
  degraded?: boolean | null;
}

export function signatureViewMeta(
  payload: SignaturePayloadLike | null | undefined,
  opts: { now?: Date; staleAfterDays?: number } = {},
): ViewMeta {
  if (!payload) return { source: 'unknown', freshness: null, display_state: 'empty' };
  const now = opts.now ?? new Date();
  const staleAfterDays = opts.staleAfterDays ?? 14;
  const ms = payload.generatedAt ? Date.parse(payload.generatedAt) : NaN;
  if (!Number.isFinite(ms)) return { source: 'unknown', freshness: null, display_state: 'degraded' };
  const stale = now.getTime() - ms > staleAfterDays * DAY_MS;
  return {
    source: 'unknown',
    freshness: new Date(ms).toISOString(),
    display_state: payload.degraded === true || stale ? 'degraded' : 'ok',
  };
}
