// Compass · ② 时间分配饼
// 4 段：战略主线 / 支线 / 救火 / 未归入主线；周初无数据时自动回退展示近 7 天。

import { TIME_PIE } from './_compassFixtures';

interface Props {
  total?: number;
  main?: number;
  branch?: number;
  firefighting?: number;
  unmapped?: number;
  windowLabel?: string;
  warning?: string;
}

export function TimePie({
  total = TIME_PIE.total,
  main = TIME_PIE.main,
  branch = TIME_PIE.branch,
  firefighting = TIME_PIE.firefighting,
  unmapped = 0,
  windowLabel = '本周',
  warning = TIME_PIE.warning,
}: Props) {
  const segs = [
    { pct: main, fill: 'rgba(62,110,140,0.72)', label: '战略主线' },
    { pct: branch, fill: 'rgba(184,147,72,0.65)', label: '支线' },
    { pct: firefighting, fill: 'rgba(176,90,74,0.7)', label: '救火' },
    { pct: unmapped, fill: 'rgba(154,146,133,0.48)', label: '未归入主线' },
  ].filter((s) => s.pct > 0);

  const sumPct = segs.reduce((a, s) => a + s.pct, 0);
  let cumulative = 0;
  const paths = segs.map((s) => {
    const normPct = sumPct > 0 ? (s.pct / sumPct) * 100 : 0;
    // 100% 单段扇形在 SVG arc 中起点=终点会消失，改为 99.95% 保证完整闭合
    const sweep = Math.min(normPct, 99.95);
    const startAngle = cumulative * 3.6 - 90;
    cumulative += normPct;
    const endAngle = startAngle + sweep * 3.6;
    const r = 42;
    const cx = 50;
    const cy = 50;
    const x1 = cx + r * Math.cos((startAngle * Math.PI) / 180);
    const y1 = cy + r * Math.sin((startAngle * Math.PI) / 180);
    const x2 = cx + r * Math.cos((endAngle * Math.PI) / 180);
    const y2 = cy + r * Math.sin((endAngle * Math.PI) / 180);
    const largeArc = sweep > 50 ? 1 : 0;
    return {
      d: `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`,
      fill: s.fill,
      label: s.label,
    };
  });

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '160px 1fr', gap: 18, alignItems: 'center' }}>
      <svg viewBox="0 0 100 100" style={{ width: 160, height: 160 }}>
        <circle cx="50" cy="50" r="42" fill="#fff" stroke="#D8CFBF" strokeWidth="1" />
        {paths.map((p, i) => (
          <path key={i} d={p.d} fill={p.fill} />
        ))}
        <circle cx="50" cy="50" r="22" fill="#FAF7F0" />
        <text x="50" y="48" textAnchor="middle" fontFamily="var(--serif)" fontStyle="italic" fontSize="10" fill="#1A2E3D">
          {total}h
        </text>
        <text x="50" y="60" textAnchor="middle" fontFamily="var(--mono)" fontSize="5" fill="rgba(26,46,61,0.45)" letterSpacing="0.8">
          {windowLabel}
        </text>
      </svg>
      <div style={{ fontSize: 12.5, lineHeight: 1.7, color: 'rgba(26,46,61,0.7)' }}>
        <div>
          <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: 'rgba(62,110,140,0.72)', marginRight: 6 }} />
          <b style={{ color: '#1A2E3D', fontWeight: 600 }}>战略主线 {main}%</b>
        </div>
        <div>
          <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: 'rgba(184,147,72,0.65)', marginRight: 6 }} />
          <b style={{ color: '#1A2E3D', fontWeight: 600 }}>支线 {branch}%</b>
        </div>
        <div>
          <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: 'rgba(176,90,74,0.7)', marginRight: 6 }} />
          <b style={{ color: '#B05A4A', fontWeight: 600 }}>救火 {firefighting}%</b>
        </div>
        <div>
          <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: 'rgba(154,146,133,0.48)', marginRight: 6 }} />
          <b style={{ color: '#6E675C', fontWeight: 600 }}>未归入主线 {unmapped}%</b>
        </div>
        {warning && (
          <div
            style={{
              marginTop: 10,
              padding: '8px 12px',
              background: unmapped >= 40 || firefighting >= 20 ? 'rgba(176,90,74,0.08)' : 'rgba(62,110,140,0.08)',
              borderLeft: `2px solid ${unmapped >= 40 || firefighting >= 20 ? '#B05A4A' : '#3E6E8C'}`,
              fontFamily: 'var(--serif)',
              fontStyle: 'italic',
              fontSize: 12.5,
              color: '#1A2E3D',
            }}
          >
            {warning}
          </div>
        )}
      </div>
    </div>
  );
}
