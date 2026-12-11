import type { PrismRoom } from './PrismRegistry';

export interface RoomPulseItem {
  room: PrismRoom['slug'];
  featureName: string;
  rowId: string | null;
  inputHint?: string;
  headline: string | null;
  topQuestion: string | null;
  findingCount: number;
  highSeverityCount: number;
  generatedAt: string | null;
  prismScore: number | null;
  /** 结果表读取失败（不是"尚未生成"） */
  loadFailed?: boolean;
  /** 模型生成降级（只有规则层结论） */
  degraded?: boolean;
  /** 超过 STALE_DAYS（14）天未更新或没有生成时间：不进"今日先看" */
  stale?: boolean;
  /** 没有证据的 high，已从 highSeverityCount 中剔除 */
  unevidencedHighCount?: number;
}

/** 与 api rooms/pulse.ts STALE_DAYS 一致 */
export const STALE_DAYS = 14;

export function ageDays(iso: string | null | undefined, now = Date.now()): number | null {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 86_400_000)) : null;
}

export type PulseSource = 'prisms' | 'planning' | 'runs';
export const PULSE_SOURCE_LABEL: Record<PulseSource, string> = {
  prisms: '六棱镜评分', planning: '规划台办结状态', runs: '待补资料提示',
};

export interface RoomsPulse {
  rooms: Partial<Record<PrismRoom['slug'], RoomPulseItem>>;
  plannedCount: number;
  savedSourceKeys: string[];
  doneSourceKeys?: string[];
  prismComputedAt: string | null;
  /** 读取失败的数据源 */
  failedSources?: PulseSource[];
  /** 后端 pickPriorityRoom 的结果：首页与飞书晨间卡共用，前端不得自行排序 */
  priorityRoom?: PrismRoom['slug'] | null;
}

export async function fetchRoomsPulse(signal?: AbortSignal): Promise<RoomsPulse> {
  const res = await fetch('/api/v1/ceo/rooms/pulse', { signal });
  if (!res.ok) throw new Error('房间概览暂时无法读取');
  return res.json();
}

export function agendaState(pulse: RoomsPulse, rowId: string | null) {
  const key = `manual:${rowId}`;
  if (pulse.doneSourceKeys?.includes(key)) return 'done';
  if (pulse.savedSourceKeys.includes(key)) return 'saved';
  return 'idle';
}

export function prismPoints(score?: number | null) {
  return typeof score === 'number' && Number.isFinite(score)
    ? Math.round(Math.max(0, Math.min(1, score)) * 100)
    : null;
}

/** "今日先看"：直接读后端算好的推荐房间（与飞书晨间卡同一口径，审计 §12 H-1） */
export function priorityRoom(pulse: RoomsPulse): RoomPulseItem | undefined {
  return pulse.priorityRoom ? pulse.rooms[pulse.priorityRoom] : undefined;
}
