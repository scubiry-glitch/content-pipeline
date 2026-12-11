// Tower · 主图「承诺漏斗」（ADR-006 P6.13）
// 回答房间的问题「谁欠谁什么？卡在哪？」：全部承诺 → 落到具名责任人 → 再定了截止日 → 已办结，逐级是子集。
// 数据: GET /api/v1/ceo/tower/funnel（承诺账本实时，与「拖延的形状」同一口径：「说话人 N」等占位不算具名）。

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

const TEAL = '#5FA39E';
const RED = '#C46A50';
const INK = '#E8EFF2';
const MUTED = 'rgba(232,239,242,0.55)';

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);

/** 留存率最低的一级就是卡点 */
export function funnelBottleneck(f: Funnel): string {
  const steps = [
    { r: f.total ? f.named / f.total : 1, text: `卡在「落到人」：${f.total} 条承诺里只有 ${f.named} 条（${pct(f.named, f.total)}%）有具名责任人` },
    { r: f.named ? f.namedDue / f.named : 1, text: `卡在「定截止日」：落到人的 ${f.named} 条里只有 ${f.namedDue} 条（${pct(f.namedDue, f.named)}%）定了截止日` },
    { r: f.namedDue ? f.namedDueDone / f.namedDue : 1, text: `卡在「办结」：有人有截止日的 ${f.namedDue} 条里只办结了 ${f.namedDueDone} 条，${f.namedDueLate} 条已逾期` },
  ];
  return steps.reduce((min, s) => (s.r < min.r ? s : min)).text;
}

export function CommitmentFunnel() {
  const [funnel, setFunnel] = useState<Funnel | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/v1/ceo/tower/funnel')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { funnel?: Funnel | null } | null) => { if (!cancelled) setFunnel(d?.funnel ?? null); })
      .catch(() => { if (!cancelled) setFunnel(null); });
    return () => { cancelled = true; };
  }, []);

  if (funnel === undefined) return <EmptyHint>加载中…</EmptyHint>;
  if (!funnel || funnel.total === 0) return <EmptyHint>承诺账本里还没有承诺</EmptyHint>;
  const f = funnel;

  const stages = [
    { label: '全部承诺', n: f.total, drop: null as string | null },
    { label: '落到具名责任人', n: f.named, drop: `没落到人 ${f.total - f.named} 条（空缺或停留在「说话人 N」）` },
    { label: '再定了截止日', n: f.namedDue, drop: `没定截止日 ${f.named - f.namedDue} 条` },
    { label: '已办结', n: f.namedDueDone, drop: `还没办结 ${f.namedDue - f.namedDueDone} 条` },
  ];
  const w = (n: number) => `${Math.max(n > 0 ? 0.6 : 0, (n / f.total) * 100)}%`;

  return (
    <div style={{ color: INK }}>
      <p style={{ margin: '0 0 14px', fontSize: 14.5, fontWeight: 600, lineHeight: 1.5 }}>{funnelBottleneck(f)}</p>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(96px, 130px) minmax(0, 1fr)', columnGap: 14, rowGap: 2, alignItems: 'center' }}>
        {stages.map((s, i) => [
          s.drop ? (
            <div key={`d${i}`} style={{ gridColumn: '2', fontSize: 11, color: MUTED, padding: '2px 0 2px 2px' }}>↓ {s.drop}</div>
          ) : null,
          <div key={`l${i}`} style={{ fontSize: 12.5, color: MUTED, textAlign: 'right' }}>{s.label}</div>,
          <div key={`b${i}`} style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <div style={{ width: w(s.n), height: 22, display: 'flex', borderRadius: 3, overflow: 'hidden', background: `rgba(95,163,158,${0.85 - i * 0.15})` }}>
              {i === 2 && f.namedDueLate > 0 && (
                <div title={`其中已逾期 ${f.namedDueLate} 条`} style={{ marginLeft: 'auto', width: `${(f.namedDueLate / Math.max(1, f.namedDue)) * 100}%`, background: RED }} />
              )}
            </div>
            <span style={{ fontFamily: 'var(--mono)', fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap' }}>
              {s.n}
              {i > 0 && <span style={{ fontWeight: 400, color: MUTED, fontSize: 11 }}> · {pct(s.n, f.total)}%</span>}
              {i === 2 && f.namedDueLate > 0 && <span style={{ fontWeight: 400, color: '#FFB89A', fontSize: 11 }}> · 其中逾期 {f.namedDueLate}</span>}
            </span>
          </div>,
        ])}
      </div>

      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 12, fontSize: 11, color: MUTED }}>
        <span><i style={{ display: 'inline-block', width: 10, height: 10, background: TEAL, borderRadius: 2, marginRight: 4, verticalAlign: '-1px' }} />每级都是上一级的一部分</span>
        <span><i style={{ display: 'inline-block', width: 10, height: 10, background: RED, borderRadius: 2, marginRight: 4, verticalAlign: '-1px' }} />已逾期（过截止日 7 天仍未办结）</span>
        <span>全部承诺里标记办结的共 {f.doneAll} 条 · 承诺账本实时</span>
      </div>
    </div>
  );
}
