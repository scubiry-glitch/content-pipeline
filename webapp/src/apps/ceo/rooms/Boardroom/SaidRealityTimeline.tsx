// Boardroom · 主图「口径 vs 现实」时间线（ADR-006 P6.12）
// 每个对不上的话题一行，横轴是日期：空心点 = 当时怎么说（汇报材料 / 讲话），实心点 = 后来实际怎样（会议 / 督办进展），
// 两者之间的连线就是差距。数据来自口径审查里每处差异引用的来源（带日期），不额外调模型。
// 没有任何带日期来源的差异时不渲染（交给 render 决定外框），避免顶部出现空块。

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { buildTimelineRows, type GapFinding, type GapMismatch, type TimelineRow } from './boardroomText';

const GOLD = '#D4A84B';
const RED = '#E07B5F';
const INK = '#F0E8D6';
const MUTED = 'rgba(240,232,214,0.55)';
const DAY_MS = 86_400_000;

function fmt(t: number): string {
  const d = new Date(t);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`;
}

function ticks(min: number, max: number, count = 5): number[] {
  if (max <= min) return [min];
  const step = (max - min) / (count - 1);
  return Array.from({ length: count }, (_, i) => min + step * i);
}

export function SaidRealityTimeline({ render }: { render: (chart: ReactNode) => ReactNode }) {
  const [rows, setRows] = useState<TimelineRow[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/v1/ceo/boardroom/consistency')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { audit?: { mismatches?: GapMismatch[]; findings?: GapFinding[] } } | null) => {
        if (cancelled) return;
        const a = d?.audit;
        setRows(a ? buildTimelineRows(a.mismatches ?? [], a.findings ?? []) : []);
      })
      .catch(() => { if (!cancelled) setRows([]); });
    return () => { cancelled = true; };
  }, []);

  const domain = useMemo(() => {
    if (!rows?.length) return null;
    const ts = rows.flatMap((r) => r.points.map((p) => p.t));
    const now = Date.now();
    const lo = Math.min(...ts);
    // 右端包含「今天」，差距一直拖到现在也看得出来；两端各留 4% 边距
    const hi = Math.max(...ts, now);
    const pad = Math.max((hi - lo) * 0.04, 2 * DAY_MS);
    return { min: lo - pad, max: hi + pad, now };
  }, [rows]);

  if (!rows?.length || !domain) return null;
  const x = (t: number) => `${(((t - domain.min) / (domain.max - domain.min)) * 100).toFixed(2)}%`;

  const chart = (
    <div style={{ color: INK }}>
      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: 11.5, color: MUTED, marginBottom: 12 }}>
        <span><Dot side="said" /> 当时怎么说（汇报材料 / 讲话）</span>
        <span><Dot side="reality" /> 后来实际怎样（会议 / 督办进展）</span>
        <span>线段 = 两者相隔的时间</span>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(110px, 180px) minmax(0, 1fr)', rowGap: 6, columnGap: 14, alignItems: 'center' }}>
        {rows.map((row, i) => {
          const said = row.points.filter((p) => p.side === 'said');
          const real = row.points.filter((p) => p.side === 'reality');
          const spanFrom = Math.min(...row.points.map((p) => p.t));
          const spanTo = Math.max(...row.points.map((p) => p.t));
          return [
            <div key={`l${i}`} title={`之前说「${row.saidBefore}」\n现在「${row.realityNow}」`} style={{ fontSize: 13, fontWeight: 600, color: GOLD, lineHeight: 1.35 }}>
              {row.topic}
            </div>,
            <div key={`t${i}`} style={{ position: 'relative', height: 44, borderBottom: '1px dashed rgba(240,232,214,0.08)' }}>
              {/* 中线 */}
              <div style={{ position: 'absolute', left: 0, right: 0, top: 22, height: 1, background: 'rgba(240,232,214,0.12)' }} />
              {/* 差距线段 */}
              {said.length > 0 && real.length > 0 && (
                <div style={{ position: 'absolute', top: 21, height: 3, left: x(spanFrom), width: `calc(${x(spanTo)} - ${x(spanFrom)})`, background: `linear-gradient(90deg, ${GOLD}, ${RED})`, opacity: 0.55, borderRadius: 2 }} />
              )}
              {said.map((p, j) => <Point key={`s${j}`} p={p} left={x(p.t)} top={4 + (j % 2) * 4} />)}
              {real.map((p, j) => <Point key={`r${j}`} p={p} left={x(p.t)} top={26 + (j % 2) * 4} />)}
            </div>,
          ];
        })}

        {/* 横轴 */}
        <div />
        <div style={{ position: 'relative', height: 20 }}>
          {ticks(domain.min, domain.max).map((t, i) => (
            <span key={i} style={{ position: 'absolute', left: x(t), transform: 'translateX(-50%)', fontFamily: 'var(--mono)', fontSize: 10, color: MUTED, whiteSpace: 'nowrap' }}>{fmt(t)}</span>
          ))}
        </div>
      </div>

      {/* 今天 */}
      <div style={{ fontSize: 10.5, color: MUTED, marginTop: 4, textAlign: 'right' }}>右端为今天（{fmt(domain.now)}）</div>
    </div>
  );
  return <>{render(chart)}</>;
}

function Dot({ side }: { side: 'said' | 'reality' }) {
  return (
    <span
      aria-hidden
      style={{
        display: 'inline-block', width: 10, height: 10, borderRadius: '50%', verticalAlign: '-1px', marginRight: 4,
        border: `2px solid ${side === 'said' ? GOLD : RED}`, background: side === 'said' ? 'transparent' : RED,
      }}
    />
  );
}

function Point({ p, left, top }: { p: { side: 'said' | 'reality'; date: string; title: string; href: string }; left: string; top: number }) {
  const label = `${p.side === 'said' ? '当时怎么说' : '后来实际'} · ${p.date} · ${p.title}`;
  const style = {
    position: 'absolute' as const, left, top, width: 14, height: 14, marginLeft: -7, borderRadius: '50%',
    border: `2px solid ${p.side === 'said' ? GOLD : RED}`, background: p.side === 'said' ? '#1a1410' : RED,
    boxSizing: 'border-box' as const, display: 'block',
  };
  return p.href
    ? <Link to={p.href} title={label} aria-label={label} style={style} />
    : <span title={label} aria-label={label} style={style} />;
}
