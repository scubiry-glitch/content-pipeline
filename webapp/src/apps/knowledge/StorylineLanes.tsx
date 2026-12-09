// webapp/src/apps/knowledge/StorylineLanes.tsx
// 故事线工作区 · 全库泳道视图（E 方案落位）：泳道 = 主体/目标组，点位置 = 最新活跃，点大小 ∝ √证据数
import { useMemo } from 'react';
import type { Card } from './storiesApi';
import { parseObjectiveLabel } from './storylinesModel';

const STATUS_COLOR: Record<string, string> = {
  new: 'var(--kb-amber, #B87B22)',
  active: 'var(--kb-sage, #4F7A65)',
  stable: 'var(--kb-ink-4, #B4BCC4)',
};
const STATUS_LABEL: Record<string, string> = { new: '新芽', active: '活跃', stable: '稳定' };

const WIDTH = 960;
const LEFT = 120;
const RIGHT = WIDTH - 16;
const AXIS_HEIGHT = 26;
const LANE_HEIGHT = 32;
const LANE_GAP = 4;
const PADDING_DAYS = 15;

interface LaneDot {
  card: Card;
  x: number;
  r: number;
  dy: number;
  showLabel: boolean;
}

interface Lane {
  label: string;
  big: boolean;
  dots: LaneDot[];
}

interface LanesLayout {
  lanes: Lane[];
  height: number;
  ticks: { x: number; label: string }[];
}

function monthLabel(d: Date): string {
  const m = d.getMonth() + 1;
  const y = d.getFullYear();
  return `${m}月${m === 1 ? `’${String(y).slice(2)}` : ''}`;
}

function buildLanes(cards: readonly Card[]): LanesLayout {
  const dated = cards.filter((c) => c.lastAt);
  if (dated.length === 0) return { lanes: [], height: 0, ticks: [] };
  const times = dated.map((c) => Date.parse(c.lastAt as string));
  const t0 = Math.min(...times) - PADDING_DAYS * 86400000;
  const t1 = Math.max(...times) + PADDING_DAYS * 86400000;
  const xOf = (at: string) => LEFT + ((Date.parse(at) - t0) / (t1 - t0)) * (RIGHT - LEFT);

  // 月份刻度
  const ticks: { x: number; label: string }[] = [];
  const cursor = new Date(t0);
  cursor.setDate(1);
  cursor.setMonth(cursor.getMonth() + 1);
  while (cursor.getTime() < t1) {
    ticks.push({ x: xOf(cursor.toISOString()), label: monthLabel(cursor) });
    cursor.setMonth(cursor.getMonth() + 1);
  }

  // 泳道：主体 → （带目标前缀的线再按目标拆子泳道）
  interface Bucket {
    label: string;
    big: boolean;
    cards: Card[];
  }
  const buckets: Bucket[] = [];
  const findBucket = (label: string, big: boolean): Bucket => {
    let b = buckets.find((x) => x.label === label);
    if (!b) {
      b = { label, big, cards: [] };
      buckets.push(b);
    }
    return b;
  };
  for (const card of cards) {
    const subject = card.subjectNames[0] ?? '未归属';
    const objective = subject === '公共事务' ? parseObjectiveLabel(card.label) : null;
    findBucket(subject, true).cards.push(card);
    if (objective) findBucket(objective, false).cards.push(card);
  }

  const lanes: Lane[] = buckets.map((bucket) => {
    const dots: LaneDot[] = [];
    const placed: { x: number; r: number; dy: number }[] = [];
    for (const card of [...bucket.cards].sort(
      (a, b) => Date.parse(a.lastAt ?? '0') - Date.parse(b.lastAt ?? '0'),
    )) {
      const x = card.lastAt ? xOf(card.lastAt) : LEFT;
      const r = 3 + Math.sqrt(card.memberCount) * 0.62;
      // 同泳道简单避让：与上一个点重叠时上下交替偏移
      let dy = 0;
      const prev = placed[placed.length - 1];
      if (prev && Math.abs(prev.x - x) < prev.r + r + 3) {
        dy = prev.dy === 0 ? (x >= prev.x ? -8 : 8) : -prev.dy;
      }
      placed.push({ x, r, dy });
      dots.push({
        card,
        x,
        r,
        dy,
        showLabel: card.memberCount >= 15 || card.status !== 'stable',
      });
    }
    return { label: bucket.label, big: bucket.big, dots };
  });

  const height = AXIS_HEIGHT + lanes.length * LANE_HEIGHT + (lanes.length - 1) * LANE_GAP + 8;
  return { lanes, height, ticks };
}

export function StorylineLanes({
  cards,
  onOpenStoryline,
}: {
  cards: readonly Card[];
  onOpenStoryline?: (key: string) => void;
}) {
  const layout = useMemo(() => buildLanes(cards), [cards]);
  if (layout.lanes.length === 0) {
    return <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>暂无带日期的故事线数据。</div>;
  }
  return (
    <div>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 14,
          fontSize: 11,
          color: 'var(--kb-ink-2, #4A5561)',
          marginBottom: 4,
        }}
      >
        {(['new', 'active', 'stable'] as const).map((s) => (
          <span key={s} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 10, height: 10, borderRadius: '50%', background: STATUS_COLOR[s] }} />
            {STATUS_LABEL[s]}
          </span>
        ))}
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <span style={{ width: 10, height: 10, borderRadius: '50%', background: 'transparent', border: '2px solid var(--kb-accent, #C25E3B)' }} />
          高信号
        </span>
        <span style={{ color: 'var(--kb-ink-3, #6b7280)' }}>点大小 ∝ √证据数 · 位置 = 最新活跃</span>
      </div>
      <svg
        role="img"
        aria-label="故事线全库泳道：每条线一个点，横向为最新活跃时间"
        viewBox={`0 ${-AXIS_HEIGHT} ${WIDTH} ${layout.height}`}
        style={{ width: '100%', height: 'auto', display: 'block' }}
      >
        {layout.ticks.map((t) => (
          <g key={t.label}>
            <line x1={t.x} y1={-14} x2={t.x} y2={layout.height - AXIS_HEIGHT} stroke="var(--kb-line-soft, #EAE6DB)" />
            <text x={t.x} y={-16} textAnchor="middle" fontSize={10} fill="var(--kb-ink-3, #6b7280)">
              {t.label}
            </text>
          </g>
        ))}
        {layout.lanes.map((lane, i) => {
          const top = i * (LANE_HEIGHT + LANE_GAP);
          const cy = top + LANE_HEIGHT / 2;
          return (
            <g key={`${lane.label}-${i}`}>
              <line x1={LEFT} y1={top + LANE_HEIGHT} x2={RIGHT} y2={top + LANE_HEIGHT} stroke="var(--kb-line-soft, #EAE6DB)" />
              <text
                x={10}
                y={cy + 4}
                fontSize={lane.big ? 11 : 10.5}
                fontWeight={lane.big ? 700 : 400}
                fill={lane.big ? 'var(--kb-ink, #1B242B)' : 'var(--kb-ink-2, #4A5561)'}
              >
                {lane.label}
              </text>
              {lane.dots.map((dot) => {
                const c = dot.card;
                const fill = STATUS_COLOR[c.status] ?? STATUS_COLOR.stable;
                const labelAt =
                  dot.showLabel && dot.x < RIGHT - 120
                    ? (
                      <text x={dot.x + dot.r + 5} y={cy + dot.dy + 3.5} fontSize={9.5} fill="var(--kb-ink-2, #4A5561)">
                        {c.label.length > 13 ? `${c.label.slice(0, 12)}…` : c.label}
                      </text>
                    )
                    : dot.showLabel
                      ? (
                        <text x={dot.x - dot.r - 5} y={cy + dot.dy + 3.5} fontSize={9.5} textAnchor="end" fill="var(--kb-ink-2, #4A5561)">
                          {c.label.length > 13 ? `${c.label.slice(0, 12)}…` : c.label}
                        </text>
                      )
                      : null;
                return (
                  <g
                    key={c.key}
                    onClick={() => onOpenStoryline?.(c.key)}
                    style={onOpenStoryline ? { cursor: 'pointer' } : undefined}
                  >
                    <title>
                      {`${c.label}（${c.subjectNames[0] ?? '未归属'}）\n${c.memberCount} 份证据 · ${
                        c.lastAt ? c.lastAt.slice(0, 10) : '无日期'
                      } · ${STATUS_LABEL[c.status] ?? c.status}${c.signal.tier === 'high' ? ' · 高信号' : ''}`}
                    </title>
                    <circle
                      cx={dot.x}
                      cy={cy + dot.dy}
                      r={dot.r}
                      fill={fill}
                      fillOpacity={c.status === 'stable' ? 0.8 : 1}
                      stroke={c.signal.tier === 'high' ? 'var(--kb-accent, #C25E3B)' : 'none'}
                      strokeWidth={c.signal.tier === 'high' ? 2 : 0}
                    />
                    {labelAt}
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
