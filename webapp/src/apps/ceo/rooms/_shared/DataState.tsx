// CEO 房间 · 数据状态组件
// FreshnessBadge：页头显示"数据截至 X · N 天前"，过期时标红并列出过期面板
// EmptyHint：面板无数据时的统一空状态（不回退到任何兜底数据）
// LoadError / readRoomJson：读取失败与"暂无数据"必须分开显示（审计 §12 R-1）

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { Link } from 'react-router-dom';
import { ceoPlanningLink } from '../../../../shared/appLinks';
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
  const workspaceId = useAuth().currentWorkspace?.id ?? null;
  const [data, setData] = useState<RoomFreshness | null>(null);
  useEffect(() => {
    let cancelled = false;
    loadFreshness(workspaceId).then((res) => {
      if (!cancelled && res && !res.degraded) setData(res.rooms[room] ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [room, workspaceId]);
  return data;
}

/** 某个数据源是否过期（给面板 meta 用） */
export function isSourceStale(f: RoomFreshness | null, source: string): boolean {
  return !!f?.staleSources.some((s) => s.source === source);
}

export function FreshnessBadge({ room, style }: { room: RoomId; style?: CSSProperties }) {
  const f = useRoomFreshness(room);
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
        color: warn ? 'var(--room-warning, #A8432F)' : 'var(--room-fresh, #2F6B45)',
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
  fontFamily: 'var(--sans)',
  fontStyle: 'normal',
  fontSize: 12,
  padding: '3px 9px',
  borderRadius: 6,
  whiteSpace: 'nowrap',
  cursor: 'help',
};

export function EmptyHint({ children = '暂无数据', style }: { children?: ReactNode; style?: CSSProperties }) {
  return (
    <div
      style={{
        padding: '28px 12px',
        textAlign: 'center',
        fontFamily: 'var(--sans)',
        fontSize: 13,
        lineHeight: 1.65,
        color: 'color-mix(in srgb, currentColor 76%, transparent)',
        border: '1px dashed rgba(140,140,140,0.35)',
        borderRadius: 'var(--ui-radius, 8px)',
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/**
 * 解析房间接口响应。非 2xx、响应不是 JSON、或 `ok: false` 一律抛错，
 * 让调用方把"读取失败"和"暂无数据"分开显示。用法：`fetch('/api/v1/ceo/...').then(readRoomJson)`
 * （保留字面量 fetch，接口契约守卫才能核对路径）。
 */
export async function readRoomJson<T = any>(res: Response): Promise<T> {
  const data = await res.json().catch(() => null);
  if (!res.ok || data == null || data.ok === false) {
    const reason = typeof data?.message === 'string' ? data.message : typeof data?.error === 'string' ? data.error : '';
    throw new Error(reason ? `${reason}（${res.status}）` : `接口返回 ${res.status}`);
  }
  return data as T;
}

export function loadErrorText(e: unknown): string {
  return e instanceof Error && e.message ? e.message : '网络错误';
}

/** 读取失败：说明是哪份数据、原因，并给重试入口。不得用 EmptyHint 代替。 */
export function LoadError({ what, reason, onRetry, style }: { what: string; reason?: string | null; onRetry?: () => void; style?: CSSProperties }) {
  return (
    <div
      role="alert"
      style={{
        padding: '16px 12px',
        fontFamily: 'var(--sans)',
        fontSize: 13,
        lineHeight: 1.65,
        color: 'var(--room-warning, #a43b2b)',
        border: '1px solid rgba(192,57,43,0.45)',
        borderRadius: 'var(--ui-radius, 8px)',
        ...style,
      }}
    >
      {what}读取失败{reason ? `：${reason}` : ''}。这不代表没有数据。
      {onRetry && (
        <button type="button" onClick={onRetry} style={{ marginLeft: 10, font: 'inherit', cursor: 'pointer' }}>重试</button>
      )}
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
