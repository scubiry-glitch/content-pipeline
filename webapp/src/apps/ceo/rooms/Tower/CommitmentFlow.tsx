// Tower · 承诺进出（ADR-006 P6.13，替换「节奏视图」7×24 热力图）
// 原热力图按「星期 × 钟点」画会议和截止日，但两者都只有日期没有钟点，几乎全落在 0 点，说明不了节奏。
// 这里只用日期：每个时段会上新增多少承诺、到期多少（其中办结 / 逾期），看承诺是在消化还是越堆越多。
// 数据: GET /api/v1/ceo/tower/commitment-flow → { flow: { unit: 'week'|'month', buckets } }（近 8 周不足 10 条时按月）

import { useEffect, useState } from 'react';
import { EmptyHint } from '../_shared/DataState';

interface Bucket { start: string; created: number; due: number; dueDone: number; dueLate: number }
interface Flow { unit: 'week' | 'month'; buckets: Bucket[] }

const TEAL = '#5FA39E';
const GREEN = '#8DBF7A';
const RED = '#C46A50';
const GREY = 'rgba(232,239,242,0.28)';
const MUTED = 'rgba(232,239,242,0.55)';
const AREA = 130;

export function flowSummary(flow: Flow): string {
  const sum = (k: keyof Omit<Bucket, 'start'>) => flow.buckets.reduce((n, b) => n + b[k], 0);
  const created = sum('created');
  const due = sum('due');
  const done = sum('dueDone');
  const late = sum('dueLate');
  const span = flow.unit === 'week' ? `近 ${flow.buckets.length} 周` : `近 ${flow.buckets.length} 个月`;
  const head = `${span}会上新增 ${created} 条承诺，到期 ${due} 条：办结 ${done}、逾期 ${late}`;
  if (created === 0 && due === 0) return `${span}没有新增或到期的承诺。`;
  if (created > Math.max(1, done) * 5) return `${head}——承诺在越堆越多，新增远快于办结。`;
  if (due > 0 && late / due >= 0.5) return `${head}——到期的一多半没办完。`;
  return `${head}。`;
}

function label(start: string, unit: Flow['unit']): string {
  return unit === 'week' ? start.slice(5) : `${Number(start.slice(5, 7))}月`;
}

export function CommitmentFlow() {
  const [flow, setFlow] = useState<Flow | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/v1/ceo/tower/commitment-flow')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { flow?: Flow | null } | null) => { if (!cancelled) setFlow(d?.flow ?? null); })
      .catch(() => { if (!cancelled) setFlow(null); });
    return () => { cancelled = true; };
  }, []);

  if (flow === undefined) return <EmptyHint>加载中…</EmptyHint>;
  if (!flow || !flow.buckets.length) return <EmptyHint>承诺账本里还没有承诺</EmptyHint>;
  const max = Math.max(1, ...flow.buckets.map((b) => Math.max(b.created, b.due)));
  const h = (n: number) => `${Math.round((n / max) * AREA)}px`;

  return (
    <div style={{ color: '#E8EFF2' }}>
      <p style={{ margin: '0 0 12px', fontSize: 13.5, lineHeight: 1.55 }}>{flowSummary(flow)}</p>

      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${flow.buckets.length}, minmax(0, 1fr))`, gap: 10, alignItems: 'end' }}>
        {flow.buckets.map((b) => {
          const pending = Math.max(0, b.due - b.dueDone - b.dueLate);
          return (
            <div key={b.start} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 0 }}>
              <div style={{ display: 'flex', gap: 3, alignItems: 'flex-end', height: AREA + 16, width: '100%', justifyContent: 'center' }}>
                {/* 新增 */}
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%', width: '42%', maxWidth: 22 }}>
                  <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: TEAL }}>{b.created || ''}</span>
                  <div title={`新增 ${b.created} 条`} style={{ width: '100%', height: h(b.created), background: TEAL, borderRadius: '2px 2px 0 0' }} />
                </div>
                {/* 到期：办结 / 逾期 / 其余 */}
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%', width: '42%', maxWidth: 22 }}>
                  <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: b.dueLate ? '#FFB89A' : MUTED }}>{b.due || ''}</span>
                  <div
                    title={`到期 ${b.due} 条：办结 ${b.dueDone}、逾期 ${b.dueLate}、宽限内或未到期 ${pending}`}
                    style={{ width: '100%', height: h(b.due), display: 'flex', flexDirection: 'column-reverse', borderRadius: '2px 2px 0 0', overflow: 'hidden' }}
                  >
                    {b.dueDone > 0 && <div style={{ flex: b.dueDone, background: GREEN }} />}
                    {b.dueLate > 0 && <div style={{ flex: b.dueLate, background: RED }} />}
                    {pending > 0 && <div style={{ flex: pending, background: GREY }} />}
                  </div>
                </div>
              </div>
              <div style={{ width: '100%', borderTop: '1px solid rgba(232,239,242,0.18)' }} />
              <span style={{ fontFamily: 'var(--mono)', fontSize: 10.5, marginTop: 5, color: MUTED }}>{label(b.start, flow.unit)}</span>
            </div>
          );
        })}
      </div>

      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 12, fontSize: 11.5, color: MUTED }}>
        {[
          [TEAL, '会上新增'],
          [GREEN, '到期 · 已办结'],
          [RED, '到期 · 已逾期（过 7 天宽限）'],
          [GREY, '到期 · 宽限内或未到期'],
        ].map(([c, t]) => (
          <span key={t}><i style={{ display: 'inline-block', width: 10, height: 10, background: c, borderRadius: 2, marginRight: 4, verticalAlign: '-1px' }} />{t}</span>
        ))}
        <span>{flow.unit === 'week' ? '按周（周一起）' : '近 8 周数据太少，改按月'} · 只用日期</span>
      </div>
    </div>
  );
}
