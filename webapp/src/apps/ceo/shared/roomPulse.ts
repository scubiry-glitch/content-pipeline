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

export function priorityRoom(pulse: RoomsPulse) {
  return Object.values(pulse.rooms)
    .filter(room => room.rowId && room.headline && prismPoints(room.prismScore) !== null && agendaState(pulse, room.rowId) !== 'done')
    .sort((a, b) => a.prismScore! - b.prismScore! || b.highSeverityCount - a.highSeverityCount)[0];
}
