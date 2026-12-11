// Tower · 承诺进出（ADR-006 P6.13；P6.15 改成「星期 × 周」日历热力图，接近原节奏视图的样子）
// 原 7×24 热力图按钟点画会议和截止日，但两者都只有日期没有钟点，几乎全落在 0 点，说明不了节奏。
// 这里只用日期，画两张并排的日历（行 = 周一…周日，列 = 近 26 周）：
//   左「会上新增」：哪天开会冒出了多少承诺；右「到期」：截止日落在哪天、到期后是办结还是逾期。
// 数据: GET /api/v1/ceo/tower/commitment-flow → { flow（周/月汇总，给一句话结论）, calendar（逐日） }

import { useEffect, useState } from 'react';
import { EmptyHint } from '../_shared/DataState';

interface Bucket { start: string; created: number; due: number; dueDone: number; dueLate: number }
interface Flow { unit: 'week' | 'month'; buckets: Bucket[] }
export interface CalendarDay { date: string; created: number; due: number; dueDone: number; dueLate: number }
export interface Calendar { start: string; today: string; days: CalendarDay[] }

const TEAL = '95,163,158';
const BLUE = '91,143,199';
const GREEN = '106,168,90';
const RED = '208,96,79';
const MUTED = 'rgba(232,239,242,0.55)';
const DAYS = ['一', '二', '三', '四', '五', '六', '日'];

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

/** 0 → 空；其余按相对最大值分 4 档（与原节奏热力图同样的深浅档） */
export function level(n: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (n <= 0 || max <= 0) return 0;
  const r = n / max;
  return r >= 0.75 ? 4 : r >= 0.45 ? 3 : r >= 0.2 ? 2 : 1;
}
const ALPHA = [0.06, 0.3, 0.5, 0.72, 0.95];

/** 日历按列（周）切开：weeks[w][d]，d=0 是周一 */
export function calendarWeeks(cal: Calendar): CalendarDay[][] {
  const weeks: CalendarDay[][] = [];
  cal.days.forEach((d, i) => {
    if (i % 7 === 0) weeks.push([]);
    weeks[weeks.length - 1].push(d);
  });
  return weeks;
}

/** 最忙的开会日（新增最多那天），给一句话补充 */
export function busiestDay(cal: Calendar): CalendarDay | null {
  return cal.days.reduce<CalendarDay | null>((best, d) => (d.created > (best?.created ?? 0) ? d : best), null);
}

function Heat({
  title, cal, value, color, tip,
}: {
  title: string;
  cal: Calendar;
  value: (d: CalendarDay) => number;
  color: (d: CalendarDay) => string;
  tip: (d: CalendarDay) => string;
}) {
  const weeks = calendarWeeks(cal);
  const max = Math.max(1, ...cal.days.map(value));
  const cols = `28px repeat(${weeks.length}, minmax(9px, 1fr))`;
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 12, color: '#E8EFF2', marginBottom: 6, fontWeight: 600 }}>{title}</div>
      {/* 月份轴：每月第一周标出 */}
      <div style={{ display: 'grid', gridTemplateColumns: cols, gap: 2, marginBottom: 3 }}>
        <span />
        {weeks.map((w, i) => {
          const m = w[0].date.slice(5, 7);
          const first = i === 0 || weeks[i - 1][0].date.slice(5, 7) !== m;
          return (
            <span key={w[0].date} style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: MUTED, whiteSpace: 'nowrap', overflow: 'visible' }}>
              {first ? `${Number(m)}月` : ''}
            </span>
          );
        })}
      </div>
      {DAYS.map((label, d) => (
        <div key={label} style={{ display: 'grid', gridTemplateColumns: cols, gap: 2, marginBottom: 2 }}>
          <span style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: d < 5 ? 'rgb(95,163,158)' : MUTED, textAlign: 'right', paddingRight: 5, alignSelf: 'center' }}>
            周{label}
          </span>
          {weeks.map((w) => {
            const day = w[d];
            if (!day) return <span key={`${w[0].date}-${d}`} />;
            const future = day.date > cal.today;
            const n = value(day);
            return (
              <div
                key={day.date}
                title={future && n === 0 ? `${day.date} · 还没到` : tip(day)}
                style={{
                  aspectRatio: '1',
                  maxHeight: 18,
                  borderRadius: 2,
                  background: n > 0 ? color(day).replace('ALPHA', String(ALPHA[level(n, max)])) : future ? 'transparent' : `rgba(${TEAL},${ALPHA[0]})`,
                  outline: day.date === cal.today ? '1px solid rgba(232,239,242,0.7)' : future ? '1px dashed rgba(232,239,242,0.12)' : 'none',
                  outlineOffset: -1,
                  cursor: 'crosshair',
                }}
              />
            );
          })}
        </div>
      ))}
    </div>
  );
}

function Scale({ rgb, label }: { rgb: string; label: string }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      {ALPHA.slice(1).map((a) => <i key={a} style={{ width: 10, height: 10, borderRadius: 2, background: `rgba(${rgb},${a})` }} />)}
      <span style={{ marginLeft: 3 }}>{label}</span>
    </span>
  );
}

export function CommitmentFlow() {
  const [data, setData] = useState<{ flow: Flow | null; calendar: Calendar | null } | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/v1/ceo/tower/commitment-flow')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { flow?: Flow | null; calendar?: Calendar | null } | null) => {
        if (!cancelled) setData(d ? { flow: d.flow ?? null, calendar: d.calendar ?? null } : null);
      })
      .catch(() => { if (!cancelled) setData(null); });
    return () => { cancelled = true; };
  }, []);

  if (data === undefined) return <EmptyHint>加载中…</EmptyHint>;
  const cal = data?.calendar;
  if (!cal || !cal.days.length || cal.days.every((d) => d.created === 0 && d.due === 0)) {
    return <EmptyHint>近半年没有新增或到期的承诺</EmptyHint>;
  }
  const busiest = busiestDay(cal);

  return (
    <div style={{ color: '#E8EFF2' }}>
      {data?.flow && <p style={{ margin: '0 0 4px', fontSize: 13.5, lineHeight: 1.55 }}>{flowSummary(data.flow)}</p>}
      {busiest && (
        <p style={{ margin: '0 0 14px', fontSize: 12.5, color: MUTED }}>
          近半年会上冒承诺最多的一天是 {busiest.date}（{busiest.created} 条）；右图红格是到期后过了 7 天还没办结的日子。
        </p>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(460px, 100%), 1fr))', gap: '18px 40px' }}>
        <Heat
          title="会上新增"
          cal={cal}
          value={(d) => d.created}
          color={() => `rgba(${TEAL},ALPHA)`}
          tip={(d) => `${d.date} · 会上新增 ${d.created} 条`}
        />
        <Heat
          title="到期（截止日落在这天）"
          cal={cal}
          value={(d) => d.due}
          color={(d) => `rgba(${d.dueLate > 0 ? RED : d.dueDone === d.due ? GREEN : BLUE},ALPHA)`}
          tip={(d) => `${d.date} · 到期 ${d.due} 条：办结 ${d.dueDone}、逾期 ${d.dueLate}、宽限内或未到期 ${d.due - d.dueDone - d.dueLate}`}
        />
      </div>

      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 12, fontSize: 11.5, color: MUTED, alignItems: 'center' }}>
        <Scale rgb={TEAL} label="新增 少→多" />
        <Scale rgb={RED} label="有逾期" />
        <Scale rgb={BLUE} label="宽限内 / 未到期" />
        <Scale rgb={GREEN} label="全部办结" />
        <span>白框 = 今天 · 虚框 = 还没到 · 只用日期，行是星期、列是周</span>
      </div>
    </div>
  );
}
