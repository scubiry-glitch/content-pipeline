// finding 的"知道了 / 暂时别提"（审计 §12 G-F2 / D-F2）
// 状态挂在 finding 的稳定 key 上（api shared/findingKey.ts：房间 + kind + 主体 id）：
// 换措辞不影响；主体变了就是另一件事，状态自然失效。已处理的 finding 不计入首页高风险、不参与"今日先看"。

import { useCallback, useEffect, useState } from 'react';
import { loadErrorText, readRoomJson } from './DataState';

export type FindingUserState = { state: 'acked' | 'snoozed'; snoozeUntil: string | null };
type Room = 'compass' | 'boardroom' | 'tower' | 'war-room' | 'situation' | 'balcony';

export function useFindingStates(room: Room) {
  const [states, setStates] = useState<Map<string, FindingUserState>>(new Map());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/v1/ceo/rooms/finding-states?room=${encodeURIComponent(room)}`)
      .then(readRoomJson)
      .then((d: { items?: Array<{ findingKey: string } & FindingUserState> }) => {
        if (cancelled) return;
        setStates(new Map((d.items ?? []).map((x) => [x.findingKey, { state: x.state, snoozeUntil: x.snoozeUntil }])));
        setError(null);
      })
      .catch((e) => { if (!cancelled) setError(loadErrorText(e)); });
    return () => { cancelled = true; };
  }, [room]);

  const set = useCallback(async (key: string, state: 'acked' | 'snoozed' | 'clear') => {
    const d = await fetch(`/api/v1/ceo/rooms/finding-states/${key}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room, state }),
    }).then(readRoomJson) as { item: ({ findingKey: string } & FindingUserState) | null };
    setStates((prev) => {
      const next = new Map(prev);
      if (d.item) next.set(key, { state: d.item.state, snoozeUntil: d.item.snoozeUntil });
      else next.delete(key);
      return next;
    });
  }, [room]);

  return { states, error, set };
}

/** 已处理的 finding 在列表里淡化显示 */
export const mutedStyle = (muted: boolean) => (muted ? { opacity: 0.5 } : undefined);

export function FindingActions({ findingKey, state, onSet, color = 'inherit' }: {
  findingKey?: string;
  state?: FindingUserState;
  onSet: (key: string, state: 'acked' | 'snoozed' | 'clear') => Promise<void>;
  color?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!findingKey) return null;
  const key = findingKey;
  const act = async (s: 'acked' | 'snoozed' | 'clear') => {
    setBusy(true); setFailed(false);
    try { await onSet(key, s); } catch { setFailed(true); } finally { setBusy(false); }
  };
  const btn = { font: 'inherit', fontSize: 11, padding: '1px 6px', marginInlineStart: 6, cursor: 'pointer', color, background: 'transparent', border: '1px solid currentColor', borderRadius: 3, opacity: 0.8 } as const;
  const label = state?.state === 'acked'
    ? '已知道，不再计入首页'
    : state?.state === 'snoozed' && state.snoozeUntil
      ? `${new Date(state.snoozeUntil).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })} 前不再提示`
      : null;
  return (
    <div style={{ marginTop: 4, fontSize: 11, color }}>
      {label
        ? <>{label}<button type="button" style={btn} disabled={busy} onClick={() => act('clear')}>撤销</button></>
        : <>
            <button type="button" style={{ ...btn, marginInlineStart: 0 }} disabled={busy} onClick={() => act('acked')}>知道了</button>
            <button type="button" style={btn} disabled={busy} onClick={() => act('snoozed')}>14 天内别再提</button>
          </>}
      {failed && <span role="alert" style={{ marginInlineStart: 6 }}>保存失败，请重试</span>}
    </div>
  );
}
