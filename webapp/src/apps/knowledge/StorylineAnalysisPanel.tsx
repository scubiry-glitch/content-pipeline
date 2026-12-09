// webapp/src/apps/knowledge/StorylineAnalysisPanel.tsx
// 故事线工作区 · 分析段（so what）：生成型空态 + 辩证布局（张力置顶 / 共识分歧对照 / 主张核查）
// 生成端点尚未接入（api 侧待补），先以诚实空态落位。
import type { Detail } from './storiesApi';

function claimStatusTone(status: string): { bg: string; fg: string; label: string } {
  if (/已核证|已核|verified|confirmed/i.test(status)) {
    return { bg: 'var(--kb-sage-soft, rgba(79,122,101,0.10))', fg: 'var(--kb-sage, #047857)', label: status };
  }
  if (/存疑|降权|disputed|risk/i.test(status)) {
    return { bg: 'var(--kb-rose-soft, rgba(185,28,28,0.06))', fg: 'var(--kb-rose, #b91c1c)', label: status };
  }
  return { bg: 'var(--kb-amber-soft, rgba(184,123,34,0.10))', fg: 'var(--kb-amber, #B87B22)', label: status || '待核' };
}

const sectionTitleStyle: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: 'var(--kb-ink-2, #4A5561)',
  margin: '12px 0 6px',
};

export function StorylineAnalysisPanel({
  richDetail,
  memberCount,
}: {
  richDetail: Detail | null;
  memberCount: number;
}) {
  const analyses = richDetail?.analysis ?? [];

  if (analyses.length === 0) {
    return (
      <div
        style={{
          border: '1px dashed var(--kb-line, #DDD8CC)',
          borderRadius: 8,
          padding: '18px 16px',
          textAlign: 'center',
        }}
      >
        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--kb-ink, #1B242B)' }}>
          分析未生成
        </div>
        <div style={{ fontSize: 12, color: 'var(--kb-ink-2, #4A5561)', margin: '6px 0 12px', lineHeight: 1.7 }}>
          本线 {memberCount} 份证据还没有跨文档综合结论。生成后给出张力、共识与分歧对照、
          主张核查与 5W2H 对齐，并经蓝军评审入库。
        </div>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 12.5,
            fontWeight: 600,
            padding: '7px 16px',
            borderRadius: 999,
            border: '1px solid var(--kb-accent, #C25E3B)',
            color: 'var(--kb-accent, #C25E3B)',
            background: 'var(--kb-accent-soft, rgba(194,94,59,0.06))',
            cursor: 'not-allowed',
            opacity: 0.85,
          }}
          title="生成端点待接入（api 侧），接入后此处可点击"
        >
          ⚡ 基于本线 {memberCount} 份证据生成分析
          <span
            style={{
              fontSize: 10,
              fontWeight: 400,
              padding: '1px 8px',
              borderRadius: 999,
              border: '1px solid var(--kb-line, #DDD8CC)',
              color: 'var(--kb-ink-3, #6b7280)',
            }}
          >
            生成端点待接入
          </span>
        </span>
      </div>
    );
  }

  const tensions = [...new Set(analyses.flatMap((a) => a.tensions))].slice(0, 3);
  const consensus = [...new Set(analyses.flatMap((a) => a.consensus))];
  const divergence = [...new Set(analyses.flatMap((a) => a.divergence))];
  const claims = analyses.flatMap((a) => a.claims);
  const fiveW2H = analyses.find((a) => Object.keys(a.fiveW2H ?? {}).length > 0)?.fiveW2H;

  return (
    <div>
      {tensions.length > 0 && (
        <div>
          <div style={sectionTitleStyle}>张力 · 未决问题（置顶）</div>
          {tensions.map((t, i) => (
            <div
              key={i}
              style={{
                border: '1px solid var(--kb-rose-soft, rgba(185,28,28,0.3))',
                background: 'var(--kb-rose-soft, rgba(185,28,28,0.04))',
                borderRadius: 8,
                padding: '8px 12px',
                marginBottom: 6,
                fontSize: 12.5,
                lineHeight: 1.6,
                color: 'var(--kb-ink, #1B242B)',
              }}
            >
              {t}
            </div>
          ))}
        </div>
      )}

      {(consensus.length > 0 || divergence.length > 0) && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 12 }}>
          <div style={{ border: '1px solid var(--kb-line-soft, #EAE6DB)', borderRadius: 8, padding: '10px 12px' }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--kb-sage, #047857)', marginBottom: 6 }}>
              共识（跨源一致）
            </div>
            <ul style={{ margin: 0, paddingLeft: 16 }}>
              {consensus.map((c, i) => (
                <li key={i} style={{ fontSize: 12, color: 'var(--kb-ink-2, #4A5561)', padding: '2px 0', lineHeight: 1.55 }}>
                  {c}
                </li>
              ))}
            </ul>
          </div>
          <div style={{ border: '1px solid var(--kb-line-soft, #EAE6DB)', borderRadius: 8, padding: '10px 12px' }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--kb-amber, #B87B22)', marginBottom: 6 }}>
              分歧（对立面可见）
            </div>
            <ul style={{ margin: 0, paddingLeft: 16 }}>
              {divergence.map((c, i) => (
                <li key={i} style={{ fontSize: 12, color: 'var(--kb-ink-2, #4A5561)', padding: '2px 0', lineHeight: 1.55 }}>
                  {c}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {claims.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div style={sectionTitleStyle}>主张核查（{claims.length}）</div>
          {claims.map((claim, i) => {
            const tone = claimStatusTone(claim.status);
            return (
              <div
                key={i}
                style={{ border: '1px solid var(--kb-line-soft, #EAE6DB)', borderRadius: 8, padding: '10px 12px', marginBottom: 8 }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span
                    style={{
                      fontSize: 10.5,
                      padding: '1px 8px',
                      borderRadius: 999,
                      background: tone.bg,
                      color: tone.fg,
                    }}
                  >
                    {tone.label}
                  </span>
                  <span style={{ fontSize: 10.5, color: 'var(--kb-ink-3, #6b7280)' }}>主张 #{i + 1}</span>
                </div>
                <p style={{ fontSize: 12.5, color: 'var(--kb-ink, #1B242B)', margin: '4px 0 0', lineHeight: 1.6 }}>
                  {claim.claim}
                </p>
                {claim.evidence && (
                  <div
                    style={{
                      marginTop: 6,
                      fontSize: 10.5,
                      padding: '2px 9px',
                      borderRadius: 5,
                      background: 'var(--kb-surface-2, var(--kb-bg-soft, #FAF8F3))',
                      border: '1px solid var(--kb-line-soft, #EAE6DB)',
                      color: 'var(--kb-ink-2, #4A5561)',
                      display: 'inline-block',
                    }}
                  >
                    📎 {claim.evidence}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {fiveW2H && (
        <div style={{ marginTop: 12 }}>
          <div style={sectionTitleStyle}>5W2H</div>
          <div
            style={{
              border: '1px solid var(--kb-line-soft, #EAE6DB)',
              borderRadius: 8,
              overflow: 'hidden',
              fontSize: 12,
            }}
          >
            {Object.entries(fiveW2H).map(([k, v], i) => (
              <div
                key={k}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '88px 1fr',
                  borderTop: i === 0 ? 'none' : '1px solid var(--kb-line-soft, #EAE6DB)',
                }}
              >
                <div
                  style={{
                    padding: '5px 9px',
                    background: 'var(--kb-surface-2, var(--kb-bg-soft, #FAF8F3))',
                    color: 'var(--kb-indigo, #395B8A)',
                    fontWeight: 600,
                  }}
                >
                  {k}
                </div>
                <div style={{ padding: '5px 9px', color: 'var(--kb-ink-2, #4A5561)', lineHeight: 1.5 }}>
                  {v || '—'}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
