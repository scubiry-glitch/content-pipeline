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
  /** 纳入规划台的 source_key：挂在 finding 集合的稳定身份上，重算不丢办结（G-F1） */
  agendaKey?: string | null;
  /** 与上一版相比：新出现 / 仍在 / 已消失的 finding 数；没有上一版时为 null（G-F2） */
  newCount?: number | null;
  persistingCount?: number | null;
  resolvedCount?: number | null;
  /** 已"知道了 / 暂时别提"的 finding 数 */
  mutedCount?: number;
}

/** 与 api rooms/pulse.ts STALE_DAYS 一致 */
export const STALE_DAYS = 14;

export function ageDays(iso: string | null | undefined, now = Date.now()): number | null {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 86_400_000)) : null;
}

export type PulseSource = 'prisms' | 'planning' | 'runs' | 'states';
export const PULSE_SOURCE_LABEL: Record<PulseSource, string> = {
  prisms: '六棱镜评分', planning: '规划台办结状态', runs: '待补资料提示', states: '"知道了 / 别再提"标记',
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

/** 判断收口要查的键：当前 agendaKey + G-F1 之前按结果行 id 写入的旧键（与 api roomAgendaKeys 一致） */
export function agendaKeysOf(item: Pick<RoomPulseItem, 'agendaKey' | 'rowId'>): string[] {
  const legacy = item.rowId ? 'manual:' + item.rowId : null;
  return [item.agendaKey, legacy].filter((k, i, a): k is string => Boolean(k) && a.indexOf(k) === i);
}

export function agendaState(pulse: RoomsPulse, item: Pick<RoomPulseItem, 'agendaKey' | 'rowId'>) {
  const keys = agendaKeysOf(item);
  if (keys.some(k => pulse.doneSourceKeys?.includes(k))) return 'done';
  if (keys.some(k => pulse.savedSourceKeys.includes(k))) return 'saved';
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
