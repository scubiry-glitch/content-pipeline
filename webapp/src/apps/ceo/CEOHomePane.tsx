// Internal · CEO 主页 — 六房间实时驾驶舱
// 聚合 /api/v1/ceo/rooms/pulse（6 个标志 AI 最新结论 + 真实六棱镜分 + 本周规划台已入项）

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PRISM_ROOMS, type PrismRoom } from './shared/PrismRegistry';
import { RoomVisual } from './shared/RoomVisual';
import { useIsMobile } from '../../prototype/_useIsMobile';
import { useCeoDirty, CeoDirtyBadge } from './shared/CeoDirtyBar';
import type { CeoDirtyItem } from '../../api/ceoDirty';
import { ceoPlanningApi } from './planning/planningApi';

interface RoomPulseItem {
  room: string;
  axis: string;
  featureName: string;
  rowId: string | null;
  headline: string | null;
  topQuestion: string | null;
  findingCount: number;
  highSeverityCount: number;
  generatedAt: string | null;
  degraded: boolean;
  prismScore: number | null;
}

interface RoomsPulse {
  generatedAt: string;
  weekStart: string;
  plannedCount: number;
  savedSourceKeys: string[];
  doneSourceKeys?: string[];
  prismComputedAt: string | null;
  rooms: Record<string, RoomPulseItem>;
}

export function CEOHomePane() {
  const [hovered, setHovered] = useState<string | null>(null);
  const [pulse, setPulse] = useState<RoomsPulse | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [savingRoom, setSavingRoom] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const { items: dirtyItems } = useCeoDirty();

  const loadPulse = useCallback(() => {
    fetch('/api/v1/ceo/rooms/pulse')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.rooms) setPulse(d as RoomsPulse); })
      .catch(() => {});
  }, []);

  useEffect(loadPulse, [loadPulse]);

  const handleRefreshAll = async () => {
    setRefreshing(true);
    setToast(null);
    try {
      const r = await fetch('/api/v1/ceo/rooms/pulse/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: false }),
      });
      const d = await r.json().catch(() => null);
      setToast(d?.ok ? `已入队 ${d.enqueued} 个房间刷新（输入未变的将 0 调用跳过）` : '刷新入队失败，请确认已选择工作区');
      window.setTimeout(() => { loadPulse(); setRefreshing(false); }, 15_000);
    } catch {
      setRefreshing(false);
      setToast('刷新请求失败');
    }
  };

  const handlePlanRoom = async (room: PrismRoom, item: RoomPulseItem) => {
    if (!item.rowId || !item.headline) return;
    setSavingRoom(room.slug);
    setToast(null);
    try {
      await ceoPlanningApi.saveItem(`manual:${item.rowId}`, {
        state: 'planned',
        title: `【${room.label}·${item.featureName}】${item.headline}`.slice(0, 280),
        nextStep: item.topQuestion?.slice(0, 480) || undefined,
      });
      setToast(`已将「${room.label} · ${item.featureName}」纳入本周规划台`);
      loadPulse();
    } catch (e: any) {
      setToast(`纳入规划台失败：${e?.message ?? '请稍后重试'}`);
    } finally {
      setSavingRoom(null);
    }
  };

  const savedSet = new Set(pulse?.savedSourceKeys ?? []);
  const doneSet = new Set(pulse?.doneSourceKeys ?? []);

  return (
    <div style={{
      padding: isMobile ? '18px 14px 40px' : '30px 44px 60px',
      minHeight: '100%', position: 'relative',
    }}>
      {/* 月光 */}
      <div
        style={{
          position: 'absolute',
          top: isMobile ? 10 : 20,
          right: isMobile ? 14 : 50,
          width: isMobile ? 56 : 80,
          height: isMobile ? 56 : 80,
          borderRadius: '50%',
          background: 'radial-gradient(circle, rgba(217,184,142,0.25), transparent 70%)',
          filter: 'blur(4px)',
          pointerEvents: 'none',
        }}
      />

      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-end', gap: 14, maxWidth: 1200, marginBottom: isMobile ? 16 : 24 }}>
        <div>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 10.5, color: '#D9B88E', letterSpacing: '0.18em', textTransform: 'uppercase', opacity: 0.85 }}>
            Internal · CEO 主页 · 六室实时脉冲
          </div>
          <h1 style={{ fontFamily: 'var(--serif)', fontStyle: 'italic', fontSize: isMobile ? 24 : 34, fontWeight: 500, margin: '4px 0 6px', letterSpacing: '-0.015em', color: '#F3ECDD', lineHeight: 1.15 }}>
            六个房间，六句最刺眼的实话。
          </h1>
          <p style={{ color: 'rgba(232,227,216,0.58)', fontSize: isMobile ? 12.5 : 13.5, margin: 0, lineHeight: 1.55 }}>
            每张卡片直接呈现该房间标志 AI 的最新结论；看中哪条可直接转入本周规划台收口。
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <button
            onClick={() => navigate('/ceo/internal/ceo/planning')}
            style={{ padding: '8px 14px', background: 'rgba(217,184,142,0.14)', border: '1px solid rgba(217,184,142,0.45)', borderRadius: 6, color: '#F3ECDD', fontSize: 12.5, cursor: 'pointer' }}
          >
            📋 规划台{pulse ? `（本周 ${pulse.plannedCount} 项）` : ''} →
          </button>
          <button
            onClick={handleRefreshAll}
            disabled={refreshing}
            style={{ padding: '8px 13px', background: 'transparent', border: '1px solid rgba(217,184,142,0.32)', borderRadius: 6, color: '#D9B88E', fontSize: 12, cursor: refreshing ? 'default' : 'pointer', opacity: refreshing ? 0.6 : 1 }}
          >
            {refreshing ? '刷新入队中…' : '⚡ 一键刷新 6 室'}
          </button>
        </div>
      </div>

      {toast && (
        <div style={{ maxWidth: 1200, marginBottom: 14, padding: '8px 14px', borderRadius: 6, background: 'rgba(95,163,158,0.14)', border: '1px solid rgba(95,163,158,0.35)', color: '#BFE4E1', fontSize: 12.5 }}>
          {toast}
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: isMobile ? '1fr' : 'repeat(3, 1fr)',
          gap: isMobile ? 12 : 18,
          maxWidth: 1200,
        }}
      >
        {PRISM_ROOMS.map((room) => {
          const rp = pulse?.rooms?.[room.slug] ?? null;
          const isDone = !!(rp?.rowId && doneSet.has(`manual:${rp.rowId}`));
          const isSaved = !!(rp?.rowId && savedSet.has(`manual:${rp.rowId}`));
          return (
            <RoomCard
              key={room.id}
              room={room}
              pulse={rp}
              isDone={isDone}
              isSaved={isSaved}
              saving={savingRoom === room.slug}
              dirtyItems={dirtyItems}
              hovered={hovered === room.id}
              onHover={() => setHovered(room.id)}
              onLeave={() => setHovered(null)}
              onEnter={() => navigate(`/ceo/internal/ceo/${room.slug}`)}
              onPlan={rp?.rowId && rp.headline ? () => void handlePlanRoom(room, rp) : undefined}
            />
          );
        })}
      </div>

      {/* 真实六棱镜分（来自 ceo_prisms，移除旧版硬编码假权重） */}
      <div
        style={{
          marginTop: isMobile ? 20 : 28,
          padding: isMobile ? '14px 14px' : '18px 24px',
          background: 'rgba(217,184,142,0.05)',
          border: '1px solid rgba(217,184,142,0.15)',
          borderRadius: 8,
          maxWidth: 1200,
        }}
      >
        <div style={{ display: 'flex', alignItems: isMobile ? 'flex-start' : 'center', flexDirection: isMobile ? 'column' : 'row', gap: isMobile ? 6 : 0, justifyContent: 'space-between', marginBottom: 14 }}>
          <div>
            <div style={{ fontFamily: 'var(--mono)', fontSize: 10, color: '#D9B88E', letterSpacing: 0.3, textTransform: 'uppercase', opacity: 0.8 }}>
              六棱镜实时分 · Live Prism Scores
            </div>
            <div style={{ fontFamily: 'var(--serif)', fontStyle: 'italic', fontSize: 15.5, color: '#F3ECDD', marginTop: 2 }}>
              六个维度的真实聚合健康度（来自 ceo_prisms，零硬编码）
            </div>
          </div>
          <div style={{ fontSize: 11, color: 'rgba(232,227,216,0.5)', fontFamily: 'var(--mono)' }}>
            {pulse?.prismComputedAt
              ? `快照截至 ${new Date(pulse.prismComputedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`
              : '暂无棱镜快照'}
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(3, 1fr)' : 'repeat(6, 1fr)', gap: isMobile ? '14px 10px' : 12 }}>
          {PRISM_ROOMS.map((r) => {
            const score = pulse?.rooms?.[r.slug]?.prismScore ?? null;
            const barPct = score == null ? 0 : Math.max(0, Math.min(100, Math.round(score * 100)));
            return (
              <div key={r.id} style={{ textAlign: 'center', cursor: 'pointer' }} onClick={() => navigate(`/ceo/internal/ceo/${r.slug}`)}>
                <div style={{ fontSize: 11.5, color: r.tone, fontWeight: 600, marginBottom: 5 }}>
                  {r.icon} {r.label}
                </div>
                <div style={{ position: 'relative', height: 6, background: 'rgba(217,184,142,0.1)', borderRadius: 99, overflow: 'hidden' }}>
                  <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${barPct}%`, background: r.tone, opacity: 0.85 }} />
                </div>
                <div style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'rgba(232,227,216,0.65)', marginTop: 4 }}>
                  {score == null ? '暂无' : score.toFixed(2)}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Panorama 入口 */}
      <button
        onClick={() => navigate('/ceo/internal/ceo/panorama')}
        style={{
          marginTop: isMobile ? 14 : 18,
          padding: isMobile ? '10px 14px' : '12px 18px',
          background: 'rgba(217,184,142,0.08)',
          border: '1px solid rgba(217,184,142,0.25)',
          borderRadius: 6,
          color: '#D9B88E',
          fontFamily: 'var(--serif)',
          fontStyle: 'italic',
          fontSize: isMobile ? 12.5 : 14,
          cursor: 'pointer',
          textAlign: 'left',
          width: isMobile ? '100%' : 'auto',
          lineHeight: 1.45,
        }}
      >
        {isMobile
          ? '🌐 全景画板 · Panorama →'
          : '🌐 全景画板 · Panorama → 六棱镜总览 + 三视图（熔炉 / 时间轴 / 冰山）'}
      </button>
    </div>
  );
}

interface CardProps {
  room: PrismRoom;
  pulse: RoomPulseItem | null;
  isDone?: boolean;
  isSaved: boolean;
  saving: boolean;
  dirtyItems: CeoDirtyItem[];
  hovered: boolean;
  onHover: () => void;
  onLeave: () => void;
  onEnter: () => void;
  onPlan?: () => void;
}

function RoomCard({ room, pulse, isDone, isSaved, saving, dirtyItems, hovered, onHover, onLeave, onEnter, onPlan }: CardProps) {
  const dateTag = pulse?.generatedAt
    ? new Date(pulse.generatedAt).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
    : null;
  return (
    <div
      onClick={onEnter}
      onMouseEnter={onHover}
      onMouseLeave={onLeave}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onEnter()}
      style={{
        position: 'relative',
        minHeight: 235,
        background: room.bg,
        color: room.ink,
        border: `1px solid ${room.tone}45`,
        borderRadius: 8,
        padding: '18px 20px',
        cursor: 'pointer',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        transform: hovered ? 'translateY(-3px)' : 'translateY(0)',
        boxShadow: hovered ? `0 12px 28px -8px ${room.tone}66` : '0 4px 12px -4px rgba(0,0,0,0.3)',
        transition: 'all 260ms cubic-bezier(.2,.7,.3,1)',
      }}
    >
      <RoomVisual kind={room.id} color={room.tone} />

      <div style={{ position: 'relative', zIndex: 2 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
            <span style={{ fontSize: 22, flexShrink: 0 }}>{room.icon}</span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontFamily: 'var(--serif)', fontStyle: 'italic', fontSize: 19, fontWeight: 600, lineHeight: 1.15 }}>
                {room.label}
              </div>
              <div style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: room.tone, letterSpacing: 0.25, textTransform: 'uppercase', marginTop: 2 }}>
                {room.room} · {pulse?.featureName ?? room.visual}
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4, flexShrink: 0 }}>
            {dirtyItems.some((d) => d.room === room.slug) && (
              <CeoDirtyBadge room={room.slug} items={dirtyItems} />
            )}
            {dateTag && (
              <span style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: room.ink, opacity: 0.55 }}>
                {dateTag}
              </span>
            )}
          </div>
        </div>

        {/* 真实标志 AI 一句话结论 */}
        <div
          style={{
            fontFamily: 'var(--serif)',
            fontSize: 14,
            fontWeight: 600,
            lineHeight: 1.48,
            color: room.ink,
            marginTop: 10,
            marginBottom: 8,
            borderLeft: `2.5px solid ${room.tone}`,
            paddingLeft: 10,
          }}
        >
          {pulse?.headline ?? `“${room.question}”`}
        </div>

        {/* 第一条尖锐问题预览 */}
        {pulse?.topQuestion && (
          <div
            style={{
              fontSize: 11.5,
              lineHeight: 1.5,
              color: room.ink,
              opacity: 0.72,
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
              marginBottom: 10,
            }}
          >
            问：{pulse.topQuestion}
          </div>
        )}
      </div>

      <div
        style={{
          position: 'relative',
          zIndex: 2,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          paddingTop: 10,
          borderTop: `1px solid ${room.tone}30`,
        }}
      >
        <div style={{ fontFamily: 'var(--mono)', fontSize: 10, color: room.ink, opacity: 0.68 }}>
          {pulse?.headline
            ? `${pulse.findingCount} 条发现${pulse.highSeverityCount > 0 ? ` · ${pulse.highSeverityCount} 高危` : ''}`
            : '尚未运行标志 AI'}
        </div>

        {onPlan ? (
          <button
            type="button"
            disabled={isDone || isSaved || saving}
            onClick={(e) => {
              e.stopPropagation();
              onPlan();
            }}
            style={{
              border: isDone ? '1px solid rgba(16,185,129,0.55)' : `1px solid ${room.tone}70`,
              background: isDone ? 'rgba(16,185,129,0.16)' : isSaved ? `${room.tone}22` : 'transparent',
              color: isDone ? '#6ee7b7' : isSaved ? room.tone : room.ink,
              borderRadius: 4,
              padding: '3px 8px',
              fontSize: 10.5,
              cursor: isDone || isSaved || saving ? 'default' : 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            {isDone ? '✓ 已收口' : isSaved ? '✓ 已入本周规划' : saving ? '写入中…' : '+ 转入本周规划'}
          </button>
        ) : (
          <span style={{ fontFamily: 'var(--serif)', fontStyle: 'italic', fontSize: 11, color: room.tone }}>
            进入 {room.room} →
          </span>
        )}
      </div>
    </div>
  );
}

export default CEOHomePane;
