// Tower · 主图「承诺漏斗」（ADR-006 P6.13，P6.15 加信息量）
// 回答房间的问题「谁欠谁什么？卡在哪？」
// 左：全部承诺 → 落到具名责任人 → 再定了截止日（其中逾期 / 未到期 / 办结），每一步标出留下的比例，卡点那步标红。
// 右：按会议月份拆开，每个月的承诺各卡在哪一级——看得出是老问题还是最近才变差。
// 数据: GET /api/v1/ceo/tower/funnel → { funnel, cohorts }（承诺账本实时，与「拖延的形状」同一口径：「说话人 N」等占位不算具名）。

import { useEffect, useState } from 'react';
import { EmptyHint } from '../_shared/DataState';

interface Funnel {
  total: number;
  named: number;
  namedDue: number;
  namedDueDone: number;
  namedDueLate: number;
  doneAll: number;
}

export interface Cohort {
  month: string;
  total: number;
  done: number;
  unowned: number;
  noDue: number;
  late: number;
  open: number;
}

// 状态色（深色底上校验过：相邻 ΔE ≥ 17，色弱可分）；两类「缺口」用中性灰，深浅区分
export const SEG = {
  unowned: { color: 'rgba(232,239,242,0.16)', label: '没落到人' },
  noDue: { color: 'rgba(232,239,242,0.38)', label: '有人没截止日' },
  late: { color: '#D0604F', label: '已逾期' },
  open: { color: '#5B8FC7', label: '未到期 / 宽限内' },
  done: { color: '#6AA85A', label: '已办结' },
} as const;
const SEG_ORDER = ['unowned', 'noDue', 'late', 'open', 'done'] as const;

const INK = '#E8EFF2';
const MUTED = 'rgba(232,239,242,0.58)';
const ALERT = '#FFB89A';

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);

/** 全账本办结不到 5%：说明办结基本没人登记，「办结」这一级不当卡点 */
export function doneUnrecorded(f: Funnel): boolean {
  return f.total > 0 && f.doneAll / f.total < 0.05;
}

/** 留存率最低的一步就是卡点；办结没人登记时只在前两步里挑 */
export function funnelBottleneckStep(f: Funnel): 0 | 1 | 2 {
  const rates: number[] = [
    f.total ? f.named / f.total : 1,
    f.named ? f.namedDue / f.named : 1,
    f.namedDue ? f.namedDueDone / f.namedDue : 1,
  ];
  const candidates = doneUnrecorded(f) ? [0, 1] : [0, 1, 2];
  return candidates.reduce((min, i) => (rates[i] < rates[min] ? i : min), candidates[0]) as 0 | 1 | 2;
}

export function funnelBottleneck(f: Funnel): string {
  const step = funnelBottleneckStep(f);
  const text = [
    `卡在「落到人」：${f.total} 条承诺里只有 ${f.named} 条（${pct(f.named, f.total)}%）有具名责任人`,
    `卡在「定截止日」：落到人的 ${f.named} 条里只有 ${f.namedDue} 条（${pct(f.namedDue, f.named)}%）定了截止日`,
    `卡在「办结」：有人有截止日的 ${f.namedDue} 条里只办结了 ${f.namedDueDone} 条，${f.namedDueLate} 条已逾期`,
  ][step];
  return doneUnrecorded(f) && f.namedDueLate > 0
    ? `${text}；定了截止日的 ${f.namedDue} 条里已逾期 ${f.namedDueLate} 条。`
    : `${text}。`;
}

const monthLabel = (m: string) => (m === 'earlier' ? '更早' : `${Number(m.slice(5, 7))}月`);

/** 最近一个够量的月份 vs 之前各月：无主率、无截止率有没有改善 */
export function cohortTrend(cohorts: Cohort[]): string | null {
  const months = cohorts.filter((c) => c.month !== 'earlier' && c.total > 0);
  const recentIdx = [...months].reverse().findIndex((c) => c.total >= 5);
  if (recentIdx < 0) return null;
  const recent = months[months.length - 1 - recentIdx];
  const before = cohorts.filter((c) => c !== recent && c.total > 0 && (c.month === 'earlier' || c.month < recent.month));
  const bt = before.reduce((n, c) => n + c.total, 0);
  if (bt < 5) return null;
  const gap = (c: { unowned: number; noDue: number; total: number }) => pct(c.unowned + c.noDue, c.total);
  const r = gap(recent);
  const b = gap({ unowned: before.reduce((n, c) => n + c.unowned, 0), noDue: before.reduce((n, c) => n + c.noDue, 0), total: bt });
  const verdict = r < b - 5 ? '在好转' : r > b + 5 ? '在变差' : '没有变化';
  return `${monthLabel(recent.month)}会上的 ${recent.total} 条里 ${r}% 没落到人或没截止日，之前是 ${b}%——${verdict}。`;
}

function Bar({ parts, width, height = 18 }: { parts: { key: string; n: number; color: string; title: string }[]; width: string; height?: number }) {
  const shown = parts.filter((p) => p.n > 0);
  return (
    <div style={{ width, height, display: 'flex', gap: 2, minWidth: shown.length ? 3 : 0 }}>
      {shown.map((p, i) => (
        <div
          key={p.key}
          title={p.title}
          style={{
            flex: `${p.n} 0 0`,
            minWidth: 2,
            background: p.color,
            borderRadius: `${i === 0 ? 3 : 0}px ${i === shown.length - 1 ? 3 : 0}px ${i === shown.length - 1 ? 3 : 0}px ${i === 0 ? 3 : 0}px`,
          }}
        />
      ))}
    </div>
  );
}

function Swatch({ color }: { color: string }) {
  return <i style={{ display: 'inline-block', width: 10, height: 10, background: color, borderRadius: 2, marginRight: 4, verticalAlign: '-1px' }} />;
}

export function CommitmentFunnel() {
  const [data, setData] = useState<{ funnel: Funnel | null; cohorts: Cohort[] } | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/v1/ceo/tower/funnel')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { funnel?: Funnel | null; cohorts?: Cohort[] } | null) => {
        if (!cancelled) setData(d ? { funnel: d.funnel ?? null, cohorts: d.cohorts ?? [] } : null);
      })
      .catch(() => { if (!cancelled) setData(null); });
    return () => { cancelled = true; };
  }, []);

  if (data === undefined) return <EmptyHint>加载中…</EmptyHint>;
  if (!data?.funnel || data.funnel.total === 0) return <EmptyHint>承诺账本里还没有承诺</EmptyHint>;
  const f = data.funnel;
  const cohorts = data.cohorts;
  const step = funnelBottleneckStep(f);
  const unrecorded = doneUnrecorded(f);
  const w = (n: number) => `${Math.max(n > 0 ? 1 : 0, (n / f.total) * 100)}%`;
  const dueOpen = Math.max(0, f.namedDue - f.namedDueDone - f.namedDueLate);
  const trend = cohortTrend(cohorts);
  const maxCohort = Math.max(1, ...cohorts.map((c) => c.total));

  const drops = [
    { keep: pct(f.named, f.total), text: `没落到人 ${f.total - f.named} 条（空缺或停在「说话人 N」）` },
    { keep: pct(f.namedDue, f.named), text: `没定截止日 ${f.named - f.namedDue} 条` },
  ];
  const stages = [
    { label: '全部承诺', n: f.total, parts: [{ key: 'all', n: f.total, color: 'rgba(95,163,158,0.75)', title: `全部 ${f.total} 条` }] },
    { label: '落到具名责任人', n: f.named, parts: [{ key: 'named', n: f.named, color: 'rgba(95,163,158,0.6)', title: `具名 ${f.named} 条` }] },
    {
      label: '再定了截止日',
      n: f.namedDue,
      parts: [
        { key: 'late', n: f.namedDueLate, color: SEG.late.color, title: `已逾期 ${f.namedDueLate} 条` },
        { key: 'open', n: dueOpen, color: SEG.open.color, title: `未到期 / 宽限内 ${dueOpen} 条` },
        { key: 'done', n: f.namedDueDone, color: SEG.done.color, title: `已办结 ${f.namedDueDone} 条` },
      ],
    },
  ];

  return (
    <div style={{ color: INK }}>
      <p style={{ margin: '0 0 4px', fontSize: 14.5, fontWeight: 600, lineHeight: 1.5 }}>{funnelBottleneck(f)}</p>
      {trend && <p style={{ margin: '0 0 14px', fontSize: 13, color: MUTED, lineHeight: 1.5 }}>{trend}</p>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(420px, 100%), 1fr))', gap: '18px 36px', marginTop: trend ? 0 : 10 }}>
        {/* 左：漏斗 */}
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 11.5, color: MUTED, marginBottom: 8 }}>整体：一步步漏掉多少</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(84px, 112px) minmax(0, 1fr)', columnGap: 12, rowGap: 3, alignItems: 'center' }}>
            {stages.map((s, i) => [
              i > 0 ? (
                <div
                  key={`d${i}`}
                  style={{
                    gridColumn: '2',
                    fontSize: 11.5,
                    padding: '3px 0 3px 2px',
                    color: step === i - 1 ? ALERT : MUTED,
                    fontWeight: step === i - 1 ? 600 : 400,
                  }}
                >
                  ↓ 留下 {drops[i - 1].keep}% · {drops[i - 1].text}{step === i - 1 ? ' ← 卡点' : ''}
                </div>
              ) : null,
              <div key={`l${i}`} style={{ fontSize: 12.5, color: MUTED, textAlign: 'right' }}>{s.label}</div>,
              <div key={`b${i}`} style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <Bar parts={s.parts} width={w(s.n)} height={22} />
                <span style={{ fontFamily: 'var(--mono)', fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap' }}>
                  {s.n}
                  {i > 0 && <span style={{ fontWeight: 400, color: MUTED, fontSize: 11 }}> · {pct(s.n, f.total)}%</span>}
                </span>
              </div>,
            ])}
          </div>
          <div style={{ fontSize: 12, color: MUTED, margin: '10px 0 0 124px', lineHeight: 1.6 }}>
            有截止日的 {f.namedDue} 条：<span style={{ color: ALERT }}>逾期 {f.namedDueLate}</span> · 未到期 {dueOpen} · 办结 {f.namedDueDone}
            {unrecorded && <><br />全账本只有 {f.doneAll} 条标了办结——多半是做完没人勾，「办结」先不算卡点。</>}
          </div>
        </div>

        {/* 右：按会议月份拆开 */}
        {cohorts.length > 0 && (
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 11.5, color: MUTED, marginBottom: 8 }}>按会议月份：每个月的承诺卡在哪一级</div>
            <div style={{ display: 'grid', gridTemplateColumns: '40px minmax(0, 1fr)', columnGap: 10, rowGap: 7, alignItems: 'center' }}>
              {cohorts.map((c) => [
                <div key={`m${c.month}`} style={{ fontFamily: 'var(--mono)', fontSize: 11.5, color: MUTED, textAlign: 'right' }}>{monthLabel(c.month)}</div>,
                <div key={`c${c.month}`} style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <Bar
                    width={`${Math.max(c.total > 0 ? 1 : 0, (c.total / maxCohort) * 82)}%`}
                    parts={SEG_ORDER.map((k) => ({ key: k, n: c[k], color: SEG[k].color, title: `${monthLabel(c.month)} · ${SEG[k].label} ${c[k]} 条（${pct(c[k], c.total)}%）` }))}
                  />
                  <span style={{ fontFamily: 'var(--mono)', fontSize: 11.5, whiteSpace: 'nowrap' }}>
                    {c.total}
                    {c.total > 0 && <span style={{ color: MUTED }}> · 缺口 {pct(c.unowned + c.noDue, c.total)}%</span>}
                  </span>
                </div>,
              ])}
            </div>
          </div>
        )}
      </div>

      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 14, fontSize: 11.5, color: MUTED }}>
        {SEG_ORDER.map((k) => <span key={k}><Swatch color={SEG[k].color} />{SEG[k].label}</span>)}
        <span>逾期 = 过截止日 7 天仍未办结 · 缺口 = 没落到人 + 没截止日 · 承诺账本实时</span>
      </div>
    </div>
  );
}
