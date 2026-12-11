// webapp/src/apps/ceo/planning/RoomsChallengesStrip.tsx
// 规划台与六房间标志 AI 的闭环桥：把 6 个房间的核心矛盾直接带进规划台，一键转入本周议程（ceo_planning_items）

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AgendaItem, ceoPlanningApi } from './planningApi';

interface RoomPulseItem {
  room: string;
  featureName: string;
  rowId: string | null;
  headline: string | null;
  topQuestion: string | null;
  findingCount: number;
  highSeverityCount: number;
  /** 纳入规划台的 source_key（G-F1：挂在 finding 集合身份上） */
  agendaKey?: string | null;
}

const ROOM_META: Record<string, { label: string; icon: string; tone: string }> = {
  compass:   { label: '罗盘',   icon: '🧭', tone: '#7BA7C4' },
  boardroom: { label: '董事会', icon: '🏛️', tone: '#D4A84B' },
  tower:     { label: '塔台',   icon: '🎯', tone: '#5FA39E' },
  'war-room':{ label: '作战室', icon: '⚔️', tone: '#D64545' },
  situation: { label: '态势',   icon: '🌐', tone: '#FFC857' },
  balcony:   { label: '阳台',   icon: '🧘', tone: '#D9B88E' },
};

export function RoomsChallengesStrip({
  agenda,
  canSave,
  save,
}: {
  agenda: AgendaItem[];
  canSave: boolean;
  save: typeof ceoPlanningApi.saveItem;
}) {
  const navigate = useNavigate();
  const [rooms, setRooms] = useState<RoomPulseItem[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/v1/ceo/rooms/pulse')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d?.rooms) return;
        const list = Object.values(d.rooms as Record<string, RoomPulseItem>).filter((r) => !!r.headline);
        setRooms(list);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  if (rooms.length === 0) return null;

  const agendaByKey = new Map(agenda.map((a) => [a.sourceKey, a]));

  const addToAgenda = async (item: RoomPulseItem) => {
    if (!item.agendaKey || !item.headline) return;
    const key = item.agendaKey;
    const meta = ROOM_META[item.room] ?? { label: item.room, icon: '•', tone: '#D9B88E' };
    setBusyKey(key);
    try {
      await save(key, {
        state: 'planned',
        title: `【${meta.label}·${item.featureName}】${item.headline}`.slice(0, 280),
        nextStep: item.topQuestion?.slice(0, 480) || undefined,
      });
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section
      style={{
        background: 'rgba(217,184,142,0.04)',
        border: '1px solid rgba(217,184,142,0.2)',
        borderRadius: 12,
        padding: 'clamp(12px, 3vw, 14px) clamp(12px, 3vw, 18px)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, marginBottom: collapsed ? 0 : 12 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '4px 10px', minWidth: 0 }}>
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: '#F4EEE1' }}>
            来自六个房间的待决挑战（{rooms.length} 室）
          </h2>
          <span style={{ fontSize: 11.5, color: 'rgba(244,238,225,0.55)' }}>
            发现矛盾 → 一键转入本周议程 → 阳台追踪自我兑现
          </span>
        </div>
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          style={{ border: 'none', background: 'transparent', color: '#D9B88E', fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0 }}
        >
          {collapsed ? '展开 ▾' : '收起 ▴'}
        </button>
      </div>

      {!collapsed && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(320px, 100%), 1fr))', gap: 10 }}>
          {rooms.map((r) => {
            const meta = ROOM_META[r.room] ?? { label: r.room, icon: '•', tone: '#D9B88E' };
            const key = r.agendaKey ?? '';
            // 兼容 G-F1 之前按结果行 id 写入的旧键
            const existing = (key ? agendaByKey.get(key) : undefined) ?? (r.rowId ? agendaByKey.get('manual:' + r.rowId) : undefined);
            const isDone = existing?.state === 'done';
            const inAgenda = !!existing;
            return (
              <div
                key={r.room}
                style={{
                  padding: '10px 12px',
                  background: 'rgba(15, 23, 42, 0.5)',
                  border: `1px solid ${meta.tone}35`,
                  borderLeft: `3px solid ${meta.tone}`,
                  borderRadius: '0 6px 6px 0',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: 6,
                }}
              >
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <button
                      type="button"
                      onClick={() => navigate(`/ceo/internal/ceo/${r.room}`)}
                      style={{ border: 'none', background: 'transparent', color: meta.tone, fontSize: 11.5, fontWeight: 600, cursor: 'pointer', padding: 0 }}
                    >
                      {meta.icon} {meta.label} · {r.featureName} →
                    </button>
                    {r.highSeverityCount > 0 && (
                      <span style={{ fontSize: 10, color: '#fca5a5', fontFamily: 'var(--mono, monospace)' }}>
                        {r.highSeverityCount} 高危
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 600, color: '#F4EEE1', lineHeight: 1.45 }}>
                    {r.headline}
                  </div>
                  {r.topQuestion && (
                    <div style={{ fontSize: 11.5, color: 'rgba(244,238,225,0.62)', lineHeight: 1.45, marginTop: 4 }}>
                      {r.topQuestion}
                    </div>
                  )}
                </div>
                {canSave && r.agendaKey && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      disabled={inAgenda || busyKey === key}
                      onClick={() => void addToAgenda(r)}
                      style={{
                        border: `1px solid ${isDone ? 'rgba(110,231,183,0.55)' : `${meta.tone}60`}`,
                        background: isDone ? 'rgba(16,185,129,0.16)' : inAgenda ? `${meta.tone}22` : 'transparent',
                        color: isDone ? '#6ee7b7' : inAgenda ? meta.tone : '#F4EEE1',
                        borderRadius: 4,
                        padding: '3px 9px',
                        fontSize: 11,
                        cursor: inAgenda || busyKey === key ? 'default' : 'pointer',
                      }}
                    >
                      {isDone ? '✓ 已收口' : inAgenda ? '✓ 已在本周议程' : busyKey === key ? '加入中…' : '+ 纳入本周议程'}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
