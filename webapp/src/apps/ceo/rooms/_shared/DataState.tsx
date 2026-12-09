// CEO 房间 · 数据状态组件
// FreshnessBadge：页头显示"数据截至 X · N 天前"，过期时标红并列出过期面板
// EmptyHint：面板无数据时的统一空状态（替代悄悄回退示例数据）

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { Link } from 'react-router-dom';
import { ceoPlanningLink } from '../../../../shared/appLinks';
import { useForceMock } from '../../../../prototype/meeting/_mockToggle';
import { latestDate, roomBadge, type RoomViewMetaLike } from './freshnessMath';

export type RoomId = 'compass' | 'boardroom' | 'tower' | 'war-room' | 'situation' | 'balcony';

interface SourceFreshness { source: string; label: string; latest: string | null; stale: boolean }
interface RoomFreshness {
  asOf: string | null;
  stale: boolean;
  sources: SourceFreshness[];
  staleSources: SourceFreshness[];
  /** 房间级 ViewMeta（ADR-006 P1.4）；旧后端没有 */
  meta?: RoomViewMetaLike;
}
interface FreshnessResponse { degraded: boolean; rooms: Record<RoomId, RoomFreshness> }

let cache: Promise<FreshnessResponse | null> | null = null;
let cacheAt = 0;
let cachedWorkspace: string | null = null;

function loadFreshness(workspaceId: string | null): Promise<FreshnessResponse | null> {
  if (!cache || workspaceId !== cachedWorkspace || Date.now() - cacheAt > 60_000) {
    cachedWorkspace = workspaceId;
    cacheAt = Date.now();
    cache = fetch('/api/v1/ceo/rooms/freshness')
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  return cache;
}

export function useRoomFreshness(room: RoomId): RoomFreshness | null {
  const forceMock = useForceMock();
  const workspaceId = useAuth().currentWorkspace?.id ?? null;
  const [data, setData] = useState<RoomFreshness | null>(null);
  useEffect(() => {
    if (forceMock) return;
    let cancelled = false;
    loadFreshness(workspaceId).then((res) => {
      if (!cancelled && res && !res.degraded) setData(res.rooms[room] ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [room, forceMock, workspaceId]);
  return data;
}

/** 某个数据源是否过期（给面板 meta 用） */
export function isSourceStale(f: RoomFreshness | null, source: string): boolean {
  return !!f?.staleSources.some((s) => s.source === source);
}

export function FreshnessBadge({ room, style }: { room: RoomId; style?: CSSProperties }) {
  const forceMock = useForceMock();
  const f = useRoomFreshness(room);
  if (forceMock) {
    return <span style={{ ...badgeBase, background: 'rgba(120,120,120,0.12)', color: '#555', ...style }}>示例数据</span>;
  }
  if (!f) return null;
  const { text, warn } = roomBadge(f);
  const title = f.sources
    .map((s) => `${s.label}：${latestDate([s.latest]) ?? '无数据'}${s.stale ? '（过期）' : ''}`)
    .join('\n');
  return (
    <span
      title={title}
      style={{
        ...badgeBase,
        background: warn ? 'rgba(196,80,60,0.12)' : 'rgba(62,140,90,0.12)',
        color: warn ? '#A8432F' : '#2F6B45',
        ...style,
      }}
    >
      {warn ? '⚠ ' : ''}
      {text}
    </span>
  );
}

const badgeBase: CSSProperties = {
  display: 'inline-block',
  fontFamily: 'var(--mono)',
  fontStyle: 'normal',
  fontSize: 11,
  padding: '3px 9px',
  borderRadius: 99,
  marginLeft: 12,
  whiteSpace: 'nowrap',
  cursor: 'help',
};

export function EmptyHint({ children = '暂无数据', style }: { children?: ReactNode; style?: CSSProperties }) {
  return (
    <div
      style={{
        padding: '28px 12px',
        textAlign: 'center',
        fontFamily: 'var(--mono)',
        fontSize: 11.5,
        color: 'rgba(90,90,90,0.7)',
        border: '1px dashed rgba(140,140,140,0.35)',
        borderRadius: 4,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/** 承诺只在规划台改：房间里只读展示，状态变更统一去"承诺清理" */
export function PlanningTriageLink({ style }: { style?: CSSProperties }) {
  return (
    <div style={{ textAlign: 'right', marginBottom: 8, ...style }}>
      <Link
        to={ceoPlanningLink()}
        style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'inherit', opacity: 0.75, textDecoration: 'underline' }}
      >
        去规划台 · 承诺清理（完成 / 延期 / 取消）→
      </Link>
    </div>
  );
}
