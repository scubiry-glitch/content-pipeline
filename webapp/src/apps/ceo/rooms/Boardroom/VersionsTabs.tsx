// Boardroom · ⑥ 一页纸摘要与完整套版
// 已从罗盘归位至董事会厅；接 /api/v1/ceo/boardroom/one-pager 与 /api/v1/ceo/boardroom/briefs 真实数据。

import { useEffect, useState } from 'react';
import { useSelectedScopes } from '../../shared/ScopePicker';
import { buildScopeQuery } from '../../_apiAdapters';

import { EmptyHint } from '../_shared/DataState';

interface Brief {
  id: string;
  scope_id: string | null;
  board_session: string | null;
  version: number;
  toc: Array<{ num?: string; section?: string; title?: string; pages?: string; future_tagged?: boolean }>;
  body_md?: string | null;
  page_count: number | null;
  status: string;
  generated_at: string | null;
  read_at: string | null;
  updated_at: string;
}

interface OnePagerData {
  id: string;
  title: string;
  subtitle: string;
  metrics: {
    alignmentScore: number;
    alignmentDelta: string | null;
    mainSharePct: number;
    firefightSharePct: number;
  };
  body_md: string | null;
  sources_footer: string;
  generated_at: string | null;
  version: number;
}

export function VersionsTabs() {
  const scopeIds = useSelectedScopes();
  const scopeKey = scopeIds.join(',');
  const [brief, setBrief] = useState<Brief | null>(null);
  const [onePager, setOnePager] = useState<OnePagerData | null>(null);
  const [tab, setTab] = useState<'onepager' | 'deck'>('onepager');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch(`/api/v1/ceo/boardroom/briefs${buildScopeQuery(scopeIds)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`/api/v1/ceo/boardroom/one-pager${buildScopeQuery(scopeIds)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ])
      .then(([bData, opData]) => {
        if (cancelled) return;
        const items = Array.isArray(bData?.items) ? (bData.items as Brief[]) : [];
        setBrief(items[0] ?? null);
        if (opData && !opData.error) setOnePager(opData as OnePagerData);
        setLoading(false);
      })
      .catch(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);

  if (loading) {
    return <div style={{ fontSize: 13, color: 'rgba(240,232,214,0.5)', fontStyle: 'italic' }}>加载…</div>;
  }
  if (!brief && !onePager) {
    return <EmptyHint>暂无董事会简报数据。生成预读包后会在这里展示一页纸摘要与完整套版。</EmptyHint>;
  }

  const toc = Array.isArray(brief?.toc) ? brief!.toc : [];

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
        {(['onepager', 'deck'] as const).map((id) => {
          const isActive = tab === id;
          const label = id === 'onepager' ? '📄 一页纸摘要' : `📚 完整套版 (${brief?.page_count ?? '?'} 页)`;
          return (
            <button
              key={id}
              onClick={() => setTab(id)}
              style={{
                padding: '7px 14px',
                border: `1px solid ${isActive ? '#D4A84B' : 'rgba(212,168,75,0.2)'}`,
                background: isActive ? 'rgba(212,168,75,0.15)' : 'transparent',
                color: isActive ? '#F0E8D6' : 'rgba(240,232,214,0.6)',
                fontFamily: 'var(--serif)',
                fontStyle: isActive ? 'normal' : 'italic',
                fontSize: 12.5,
                fontWeight: isActive ? 600 : 500,
                borderRadius: 4,
                cursor: 'pointer',
              }}
            >
              {label}
            </button>
          );
        })}
      </div>

      {tab === 'onepager' && (
        <div
          style={{
            background: 'linear-gradient(180deg, #F3ECDD 0%, #E8DDC2 100%)',
            color: '#1A1410',
            padding: '20px 24px',
            borderRadius: 4,
            fontFamily: 'var(--serif)',
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              height: 3,
              background: '#D4A84B',
            }}
          />
          <div
            style={{
              fontFamily: 'var(--mono)',
              fontSize: 9.5,
              letterSpacing: '0.25em',
              color: 'rgba(26,20,16,0.55)',
              textTransform: 'uppercase',
            }}
          >
            {brief?.board_session ?? 'BOARD'} · v{onePager?.version ?? brief?.version ?? 1} · {brief?.status ?? 'draft'}
          </div>
          <div
            style={{
              fontStyle: 'italic',
              fontSize: 17,
              fontWeight: 600,
              margin: '6px 0 6px',
              lineHeight: 1.4,
            }}
          >
            {onePager?.title ?? `${brief?.board_session ?? '董事会简报'} · 一页纸摘要`}
          </div>
          {onePager?.subtitle && (
            <div style={{ fontSize: 11.5, color: 'rgba(26,20,16,0.6)', marginBottom: 12 }}>
              {onePager.subtitle}
            </div>
          )}

          {onePager?.body_md ? (
            <div
              style={{
                fontSize: 13,
                lineHeight: 1.75,
                color: 'rgba(26,20,16,0.88)',
                whiteSpace: 'pre-wrap',
                maxHeight: 340,
                overflowY: 'auto',
              }}
            >
              {onePager.body_md}
            </div>
          ) : toc.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {toc.slice(0, 6).map((s, i) => (
                <div
                  key={i}
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    gap: 8,
                    fontSize: 12.5,
                    color: s.future_tagged ? '#A8451E' : 'inherit',
                    fontWeight: s.future_tagged ? 600 : 500,
                  }}
                >
                  <span style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: '#9E7423', width: 20 }}>
                    {s.num ?? String(i + 1).padStart(2, '0')}
                  </span>
                  <span style={{ flex: 1 }}>{s.title ?? s.section ?? '—'}</span>
                  <span style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: 'rgba(26,20,16,0.5)' }}>
                    {s.pages ?? ''}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 12.5, color: 'rgba(26,20,16,0.65)', fontStyle: 'italic' }}>
              当前简报尚无正文内容。
            </div>
          )}

          {onePager?.sources_footer && (
            <div
              style={{
                marginTop: 12,
                paddingTop: 8,
                borderTop: '1px solid rgba(26,20,16,0.14)',
                fontFamily: 'var(--mono)',
                fontSize: 9.5,
                color: 'rgba(26,20,16,0.5)',
              }}
            >
              {onePager.sources_footer}
            </div>
          )}
        </div>
      )}

      {tab === 'deck' && (
        <div>
          <div
            style={{
              fontFamily: 'var(--mono)',
              fontSize: 10,
              color: 'rgba(240,232,214,0.5)',
              marginBottom: 10,
              letterSpacing: 0.2,
            }}
          >
            完整版目录 · {toc.length} 章节 · {brief?.page_count ?? '?'} 页
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {toc.map((s, i) => (
              <div
                key={i}
                style={{
                  display: 'flex',
                  alignItems: 'baseline',
                  gap: 12,
                  padding: '8px 12px',
                  background: s.future_tagged ? 'rgba(168,69,30,0.08)' : 'rgba(212,168,75,0.04)',
                  border: '1px solid rgba(212,168,75,0.18)',
                  borderLeft: s.future_tagged ? '3px solid #FFB89A' : '3px solid rgba(212,168,75,0.4)',
                  borderRadius: '0 3px 3px 0',
                  fontSize: 12.5,
                  color: '#F0E8D6',
                  fontFamily: 'var(--serif)',
                  fontStyle: 'italic',
                }}
              >
                <span
                  style={{
                    fontFamily: 'var(--mono)',
                    fontSize: 10,
                    color: '#D4A84B',
                    fontWeight: 600,
                    width: 22,
                  }}
                >
                  {s.num ?? String(i + 1).padStart(2, '0')}
                </span>
                <span style={{ flex: 1 }}>{s.title ?? s.section ?? '—'}</span>
                {s.future_tagged && (
                  <span
                    style={{
                      fontFamily: 'var(--mono)',
                      fontSize: 9,
                      padding: '2px 8px',
                      background: 'rgba(255,184,154,0.18)',
                      color: '#FFB89A',
                      border: '1px solid rgba(255,184,154,0.4)',
                      borderRadius: 99,
                      letterSpacing: 0.2,
                    }}
                  >
                    future
                  </span>
                )}
                <span
                  style={{
                    fontFamily: 'var(--mono)',
                    fontSize: 10,
                    color: 'rgba(240,232,214,0.5)',
                  }}
                >
                  {s.pages}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
