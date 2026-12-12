// 「核 · 质量」：决策质量 + 会议代价（P6.17 分别从原 A 文末、原 B 右栏移入）
import { SectionLabel } from './_atoms';
import { useMeetingHealth } from './MeetingDetailShell';
import { useIsMobile } from '../../shared/useIsMobile';

// 决策质量 5D（P6.17 从 A 视图文末移到「核 · 质量」）
// 数据源：useMeetingHealth() — Shell 已统一拉好；此处只读不抓
// anchor: id='quality-section'，对应顶部"质量"徽章点击平滑滚动
export function SecQualityAudit() {
  const isMobile = useIsMobile();
  const health = useMeetingHealth();
  const q = health?.quality;
  return (
    <section id="quality-section" style={{ maxWidth: 860 }}>
      <SectionLabel>质量审定 · Decision Quality</SectionLabel>
      {!q ? (
        <div style={{ marginTop: 18, padding: '16px 20px', background: 'var(--paper-2)', borderRadius: 6, color: 'var(--ink-3)', fontSize: 12.5 }}>
          本场还没有决策质量评估。
        </div>
      ) : (
        <div style={{ marginTop: 18 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 16, marginBottom: 18 }}>
            <div style={{ fontFamily: 'var(--serif)', fontSize: 36, fontWeight: 600, color: 'var(--ink)' }}>
              {q.overall.toFixed(2)}
            </div>
            <div style={{ fontSize: 12, color: 'var(--ink-3)', fontFamily: 'var(--mono)' }}>
              五维加权 · 满分 1
            </div>
          </div>
          <div style={{
            display: 'grid',
            gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(5, 1fr)',
            gap: isMobile ? 8 : 12,
          }}>
            {q.dims.map((d) => (
              <div key={d.id} style={{ background: 'var(--paper-2)', border: '1px solid var(--line-2)', borderRadius: 6, padding: 14 }}>
                <div style={{ fontSize: 11, color: 'var(--ink-3)', fontFamily: 'var(--mono)' }}>{d.label}</div>
                <div style={{ fontFamily: 'var(--serif)', fontSize: 22, fontWeight: 600, color: 'var(--ink)', marginTop: 4 }}>
                  {d.score.toFixed(2)}
                </div>
                <div style={{ height: 4, background: 'var(--line-2)', borderRadius: 2, marginTop: 8, overflow: 'hidden' }}>
                  <div style={{ width: `${Math.max(0, Math.min(1, d.score)) * 100}%`, height: '100%', background: 'oklch(0.55 0.16 285)' }} />
                </div>
                {d.note && (
                  <div style={{ fontSize: 11.5, color: 'var(--ink-2)', fontFamily: 'var(--serif)', fontStyle: 'italic', lineHeight: 1.5, marginTop: 10 }}>
                    {d.note}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}


// 会议必要性 + 张力峰值
export function CostAndTensionCard() {
  const health = useMeetingHealth();
  const n = health?.necessity;
  const t = health?.tension;
  const verdictLabel = (v?: string) =>
    v === 'async_ok' ? '本可异步' : v === 'partial' ? '部分必要' : v === 'needed' ? '确有必要' : '—';
  const verdictColor = (v?: string) =>
    v === 'async_ok' ? 'oklch(0.40 0.10 30)'
    : v === 'partial' ? 'oklch(0.45 0.09 75)'
    : v === 'needed'  ? 'oklch(0.40 0.09 160)'
    : 'var(--ink-3)';
  return (
    <div id="necessity-section" style={{
      padding: '14px 16px', border: '1px solid var(--line-2)', borderRadius: 6,
      background: 'var(--paper-2)', maxWidth: 860,
    }}>
      <SectionLabel>这场会的代价 · Cost & Tension</SectionLabel>
      {!n && !t ? (
        <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 8 }}>
          本场还没有会议必要性评估。
        </div>
      ) : (
        <>
          {n && (
            <div style={{ marginTop: 10 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <span style={{
                  fontFamily: 'var(--serif)', fontSize: 18, fontWeight: 600,
                  color: verdictColor(n.verdict),
                }}>
                  {verdictLabel(n.verdict)}
                </span>
                {n.suggestedDurationMin !== undefined && (
                  <span style={{ fontSize: 11, color: 'var(--ink-3)', fontFamily: 'var(--mono)' }}>
                    建议 {n.suggestedDurationMin} 分钟
                  </span>
                )}
              </div>
              {Array.isArray(n.reasons) && n.reasons.length > 0 && (
                <ul style={{ margin: '6px 0 0', padding: 0, listStyle: 'none' }}>
                  {n.reasons.slice(0, 3).map((r, i) => (
                    <li key={i} style={{ fontSize: 11.5, color: 'var(--ink-2)', lineHeight: 1.5, marginTop: 3 }}>
                      · {typeof r === 'string' ? r : r.t || r.k || ''}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {t && t.count > 0 && (
            <div id="tension-section" style={{
              marginTop: 12, paddingTop: 10, borderTop: '1px dashed var(--line-2)',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 11, color: 'var(--ink-3)', fontFamily: 'var(--mono)' }}>张力</span>
                <span style={{ fontFamily: 'var(--serif)', fontSize: 16, fontWeight: 600, color: 'oklch(0.40 0.11 25)' }}>
                  {t.peakIntensity.toFixed(2)}
                </span>
                <span style={{ fontSize: 11, color: 'var(--ink-3)' }}>峰值</span>
                <span style={{ marginLeft: 'auto', fontSize: 10.5, color: 'var(--ink-3)', fontFamily: 'var(--mono)' }}>
                  {t.count} 处
                </span>
              </div>
              {/* 简易强度条：max=1，按 peakIntensity 显示 */}
              <div style={{ height: 4, background: 'var(--line-2)', borderRadius: 2, marginTop: 6, overflow: 'hidden' }}>
                <div style={{
                  width: `${Math.min(100, Math.max(0, t.peakIntensity * 100))}%`,
                  height: '100%',
                  background: 'oklch(0.60 0.16 25)',
                }} />
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

