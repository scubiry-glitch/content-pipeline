// Boardroom · ⑦ 历史简报档案（原在罗盘，现归位至董事会厅）
// 按 board_session 分组列出 ceo_briefs 全部历史版本

import { useEffect, useState } from 'react';
import { useSelectedScopes } from '../../shared/ScopePicker';
import { buildScopeQuery } from '../../_apiAdapters';

import { EmptyHint } from '../_shared/DataState';

interface Brief {
  id: string;
  board_session: string | null;
  version: number;
  page_count: number | null;
  status: string;
  generated_at: string | null;
  updated_at: string;
}

export function BriefArchives() {
  const scopeIds = useSelectedScopes();
  const scopeKey = scopeIds.join(',');
  const [briefs, setBriefs] = useState<Brief[]>([]);
  const [activeSession, setActiveSession] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** 后端 LIMIT 30；total 是截断前的真实份数 */
  const [total, setTotal] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/v1/ceo/boardroom/briefs${buildScopeQuery(scopeIds)}`)
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((d: { items: Brief[]; total?: number }) => {
        if (cancelled) return;
        const items = Array.isArray(d?.items) ? d.items : [];
        setBriefs(items);
        setTotal(Number(d?.total ?? items.length));
        const first = items.find((b) => b.board_session)?.board_session ?? (items.length > 0 ? '未分类' : null);
        setActiveSession(first);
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

  const sessions: Record<string, Brief[]> = {};
  for (const b of briefs) {
    const k = b.board_session ?? '未分类';
    (sessions[k] ??= []).push(b);
  }
  const sessionKeys = Object.keys(sessions);

  if (sessionKeys.length === 0) {
    return <EmptyHint>无历史档案。每一份董事会预读包定稿后会出现在这里。</EmptyHint>;
  }

  return (
    <div>
      {total > briefs.length && (
        <div style={{ marginBottom: 8, fontFamily: 'var(--mono)', fontSize: 10, color: 'rgba(196,106,80,0.9)' }}>
          仅显示最新 {briefs.length} 份，共 {total} 份（更早的未加载）
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        {sessionKeys.map((k) => {
          const isActive = k === activeSession;
          return (
            <button
              key={k}
              onClick={() => setActiveSession(k)}
              style={{
                padding: '6px 12px',
                border: `1px solid ${isActive ? '#D4A84B' : 'rgba(212,168,75,0.25)'}`,
                background: isActive ? 'rgba(212,168,75,0.16)' : 'transparent',
                color: isActive ? '#F0E8D6' : 'rgba(240,232,214,0.65)',
                fontFamily: 'var(--serif)',
                fontStyle: isActive ? 'normal' : 'italic',
                fontSize: 12,
                fontWeight: isActive ? 600 : 500,
                borderRadius: 4,
                cursor: 'pointer',
              }}
            >
              {k}
              <span
                style={{
                  marginLeft: 6,
                  fontFamily: 'var(--mono)',
                  fontSize: 9.5,
                  fontStyle: 'normal',
                  fontWeight: 400,
                  opacity: 0.65,
                }}
              >
                {sessions[k].length}
              </span>
            </button>
          );
        })}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {(activeSession ? sessions[activeSession] ?? [] : []).map((b) => (
          <div
            key={b.id}
            style={{
              display: 'grid',
              gridTemplateColumns: '60px 1fr auto auto',
              gap: 14,
              alignItems: 'center',
              padding: '8px 12px',
              background: 'rgba(212,168,75,0.04)',
              border: '1px solid rgba(212,168,75,0.18)',
              borderLeft: `3px solid ${b.status === 'sent' ? '#6A9A5C' : b.status === 'draft' ? '#D4A84B' : 'rgba(212,168,75,0.35)'}`,
              borderRadius: '0 3px 3px 0',
              fontSize: 12,
            }}
          >
            <span
              style={{
                fontFamily: 'var(--mono)',
                fontSize: 11,
                color: '#D4A84B',
                fontWeight: 600,
              }}
            >
              v{b.version}
            </span>
            <span
              style={{
                fontFamily: 'var(--serif)',
                fontStyle: 'italic',
                color: '#F0E8D6',
              }}
            >
              {b.page_count ?? '?'} 页 · {new Date(b.updated_at).toLocaleDateString('zh-CN')}
            </span>
            <span
              style={{
                fontFamily: 'var(--mono)',
                fontSize: 9.5,
                color: 'rgba(240,232,214,0.55)',
              }}
            >
              {b.generated_at ? '已生成' : '草稿'}
            </span>
            <span
              style={{
                fontFamily: 'var(--mono)',
                fontSize: 10,
                padding: '2px 9px',
                background:
                  b.status === 'sent'
                    ? 'rgba(106,154,92,0.18)'
                    : b.status === 'draft'
                    ? 'rgba(212,168,75,0.18)'
                    : 'rgba(240,232,214,0.1)',
                color:
                  b.status === 'sent'
                    ? '#A6CC9A'
                    : b.status === 'draft'
                    ? '#D4A84B'
                    : 'rgba(240,232,214,0.55)',
                borderRadius: 99,
                letterSpacing: 0.2,
              }}
            >
              {b.status}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
