// Compass · 每周时间走势（原协调房间「节奏脉搏」，ADR-006 P6.13 搬到方向房间并重画）
// 数据源: /api/v1/ceo/tower/pulse?weeks=8 → weeks: [{weekStart, mainHours, branchHours, firefightingHours}], planLine
// 与「时间分配」饼图同一份 ceo_attention_alloc：饼图看一段时间的占比，这里看逐周的变化。
// 每周一根堆叠柱（主线 / 支线 / 救火），柱上标小时数；没有记录的周留空，不画成 0。
// planLine 为 null（没有用户设定的周预算）时不画计划线，也不拿它做判据。

import { EmptyHint } from '../_shared/DataState';
import { useEffect, useMemo, useState } from 'react';
import { useGlobalScope } from '../../shared/GlobalScopeFilter';
import { buildScopeQuery } from '../../_apiAdapters';

interface PulseApi {
  weeks: Array<{ weekStart: string; mainHours: number; firefightingHours: number; branchHours?: number }>;
  planLine: number | null;
}

const SERIES = [
  { key: 'main', label: '战略主线', color: '#3E6E8C' },
  { key: 'branch', label: '支线', color: '#B89348' },
  { key: 'fire', label: '救火', color: '#B05A4A' },
] as const;

interface WeekSlot { weekStart: string; main: number; branch: number; fire: number; total: number; hasData: boolean }

const DAY_MS = 86_400_000;
const BAR_AREA = 150;

/** 以最近一个有记录的周为终点，往前排 8 个周位；缺的周留空 */
export function weekSlots(weeks: PulseApi['weeks'], count = 8): WeekSlot[] {
  if (!weeks.length) return [];
  const byDay = new Map(weeks.map((w) => [w.weekStart.slice(0, 10), w]));
  const last = [...byDay.keys()].sort().at(-1)!;
  const lastMs = Date.parse(last + 'T00:00:00Z');
  return Array.from({ length: count }, (_, i) => {
    const day = new Date(lastMs - (count - 1 - i) * 7 * DAY_MS).toISOString().slice(0, 10);
    const w = byDay.get(day);
    const main = w?.mainHours ?? 0;
    const branch = w?.branchHours ?? 0;
    const fire = w?.firefightingHours ?? 0;
    return { weekStart: day, main, branch, fire, total: main + branch + fire, hasData: Boolean(w) };
  });
}

const fmtH = (h: number) => (Number.isInteger(h) ? String(h) : h.toFixed(1));

export function RhythmPulse() {
  const { scopeIds } = useGlobalScope();
  const scopeKey = scopeIds.join(',');
  const [api, setApi] = useState<PulseApi | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/v1/ceo/tower/pulse${buildScopeQuery(scopeIds)}`)
      .then((r) => r.json())
      .then((d) => { if (!cancelled) setApi(d as PulseApi); })
      .catch(() => { if (!cancelled) setApi({ weeks: [], planLine: null }); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);

  const view = useMemo(() => {
    const slots = weekSlots(api?.weeks ?? []);
    const planLine = api?.planLine ?? null;
    const maxH = Math.max(1, planLine ?? 0, ...slots.map((s) => s.total));
    const withData = slots.filter((s) => s.hasData && s.total > 0);
    const latest = [...slots].reverse().find((s) => s.hasData);
    const share = (s: { main: number; total: number }) => (s.total > 0 ? Math.round((s.main / s.total) * 100) : 0);
    const avgMainShare = withData.length
      ? Math.round(withData.reduce((sum, s) => sum + s.main, 0) / Math.max(1, withData.reduce((sum, s) => sum + s.total, 0)) * 100)
      : 0;
    // 记录停在几周前时不能说「最近一周」
    const stale = latest ? Date.now() - Date.parse(latest.weekStart + 'T00:00:00Z') > 14 * DAY_MS : false;
    const summary = latest && latest.total > 0
      ? `${stale ? '最近有记录的一周' : '最近一周'}（${latest.weekStart.slice(5)} 起）主线 ${fmtH(latest.main)}h · 支线 ${fmtH(latest.branch)}h · 救火 ${fmtH(latest.fire)}h；主线占 ${share(latest)}%，${withData.length} 周平均 ${avgMainShare}%。`
      : '最近一周没有记录。';
    return {
      slots,
      maxH,
      summary,
      planLabel: planLine === null ? null : `计划 ${planLine}h`,
      planPct: planLine === null ? null : (planLine / maxH) * 100,
    };
  }, [api]);

  if (!api) return <EmptyHint>加载中…</EmptyHint>;
  if (!view.slots.length) return <EmptyHint>近 8 周没有时间分配记录</EmptyHint>;

  return (
    <div>
      <p style={{ margin: '0 0 12px', fontSize: 13.5, lineHeight: 1.55 }}>{view.summary}</p>

      <div style={{ position: 'relative', display: 'grid', gridTemplateColumns: `repeat(${view.slots.length}, minmax(0, 1fr))`, gap: 10, alignItems: 'end' }}>
        {view.planPct !== null && view.planLabel && (
          <div style={{ position: 'absolute', left: 0, right: 0, bottom: `calc(${(view.planPct / 100) * BAR_AREA}px + 34px)`, borderTop: '1px dashed #B89348', fontSize: 10, color: '#8A6D2F' }}>
            {view.planLabel}
          </div>
        )}
        {view.slots.map((s, i) => {
          const isLast = i === view.slots.length - 1;
          return (
            <div key={s.weekStart} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 0 }}>
              <span style={{ fontFamily: 'var(--mono)', fontSize: 11, fontWeight: 600, marginBottom: 4, color: s.hasData ? 'inherit' : 'rgba(26,46,61,0.35)' }}>
                {s.hasData ? `${fmtH(s.total)}h` : '无记录'}
              </span>
              <div
                title={s.hasData ? `${s.weekStart} 起：主线 ${fmtH(s.main)}h · 支线 ${fmtH(s.branch)}h · 救火 ${fmtH(s.fire)}h` : `${s.weekStart} 起：没有记录`}
                style={{ width: '100%', maxWidth: 46, height: BAR_AREA, display: 'flex', flexDirection: 'column-reverse', borderBottom: '1px solid rgba(26,46,61,0.25)' }}
              >
                {s.hasData ? SERIES.map((ser) => {
                  const h = s[ser.key];
                  return h > 0 ? <div key={ser.key} style={{ height: `${(h / view.maxH) * 100}%`, background: ser.color, opacity: isLast ? 1 : 0.8 }} /> : null;
                }) : <div style={{ height: '100%', border: '1px dashed rgba(26,46,61,0.18)', borderBottom: 0 }} />}
              </div>
              <span style={{ fontFamily: 'var(--mono)', fontSize: 10.5, marginTop: 5, color: isLast ? 'inherit' : 'rgba(26,46,61,0.55)', fontWeight: isLast ? 600 : 400 }}>
                {s.weekStart.slice(5)}
              </span>
            </div>
          );
        })}
      </div>

      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 12, fontSize: 11.5, color: 'rgba(26,46,61,0.62)' }}>
        {SERIES.map((ser) => (
          <span key={ser.key}><i style={{ display: 'inline-block', width: 10, height: 10, background: ser.color, borderRadius: 2, marginRight: 4, verticalAlign: '-1px' }} />{ser.label}</span>
        ))}
        {view.planLabel && <span><i style={{ display: 'inline-block', width: 12, borderTop: '1px dashed #B89348', marginRight: 4, verticalAlign: 'middle' }} />计划线</span>}
        <span>按会议时长估算，缺时长的会议按 1h 计；未归入主线的不在此图</span>
      </div>
    </div>
  );
}
