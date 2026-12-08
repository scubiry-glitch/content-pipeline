// Situation · ② 外部信号墙
// 数据源: /api/v1/ceo/situation/signals → items: [{stakeholder_name, signal_text, sentiment, captured_at, kind}]
// fallback: forceMock=true 或 API 空时, 用 _situationFixtures.SIGNALS

import { EmptyHint } from '../_shared/DataState';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { SIGNALS, type SignalCard } from './_situationFixtures';
import { useGlobalScope } from '../../../../prototype/ceo/shared/GlobalScopeFilter';
import { buildScopeQuery } from '../../../../prototype/ceo/_apiAdapters';
import { useForceMock } from '../../../../prototype/meeting/_mockToggle';

interface ApiSignal {
  id: string;
  stakeholder_id: string | null;
  stakeholder_name: string | null;
  kind: string | null;
  signal_text: string;
  sentiment: string | number | null;
  captured_at: string;
  source_url?: string | null;
  ref_asset_id?: string | null;
  asset_title?: string | null;
  source_type?: 'ceo_signal' | 'kb';
}

interface RichSignalCard extends SignalCard {
  sourceType?: 'ceo_signal' | 'kb';
  refAssetId?: string | null;
  assetTitle?: string | null;
}

const TONE_STYLES: Record<SignalCard['tone'], { bg: string; border: string; ink: string }> = {
  pos: { bg: 'rgba(95,163,158,0.08)', border: 'rgba(95,163,158,0.4)', ink: '#A5DDD7' },
  neg: { bg: 'rgba(196,106,80,0.08)', border: 'rgba(196,106,80,0.4)', ink: '#FFB89A' },
  warn: { bg: 'rgba(196,155,77,0.08)', border: 'rgba(196,155,77,0.4)', ink: '#FFE7BA' },
  neutral: { bg: 'rgba(102,121,181,0.05)', border: 'rgba(102,121,181,0.25)', ink: 'rgba(253,243,212,0.65)' },
};

function sentimentToTone(s: string | number | null, sourceType?: string): SignalCard['tone'] {
  if (s != null && s !== '') {
    const num = Number(s);
    if (!Number.isNaN(num)) {
      if (num >= 0.2) return 'pos';
      if (num <= -0.2) return 'neg';
      return 'neutral';
    }
    const v = String(s).toLowerCase();
    if (v.includes('pos')) return 'pos';
    if (v.includes('neg')) return 'neg';
    if (v.includes('urgent') || v.includes('warn')) return 'warn';
  }
  return sourceType === 'kb' ? 'warn' : 'neutral';
}

function adapt(items: ApiSignal[]): RichSignalCard[] {
  return items.map((s) => ({
    source: s.stakeholder_name ?? '外部信号',
    date: s.captured_at?.slice(0, 10) ?? '?',
    text: s.signal_text,
    tag: s.source_type === 'kb' ? '知识库研报' : (s.kind ?? '会议外部信号'),
    impact: '',
    tone: sentimentToTone(s.sentiment, s.source_type),
    sourceType: s.source_type,
    refAssetId: s.ref_asset_id ?? null,
    assetTitle: s.asset_title ?? null,
  }));
}

export function SignalWall() {
  const navigate = useNavigate();
  const forceMock = useForceMock();
  const { scopeIds } = useGlobalScope();
  const scopeKey = scopeIds.join(',');
  const [items, setItems] = useState<ApiSignal[] | null>(null);

  useEffect(() => {
    if (forceMock) return;
    let cancelled = false;
    fetch(`/api/v1/ceo/situation/signals${buildScopeQuery(scopeIds)}`)
      .then((r) => r.json())
      .then((d) => { if (!cancelled) setItems((d?.items as ApiSignal[]) ?? []); })
      .catch(() => { if (!cancelled) setItems([]); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, forceMock]);

  const cards = useMemo(() => {
    if (forceMock || !items) return SIGNALS as RichSignalCard[];
    if (items.length === 0) return SIGNALS as RichSignalCard[];
    return adapt(items);
  }, [forceMock, items]);

  if (!forceMock && (!items || items.length === 0)) {
    return <EmptyHint>{items ? '暂无外部信号 · 尚未接入真实信号源' : '加载中…'}</EmptyHint>;
  }
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(2, 1fr)',
        gap: 8,
        maxHeight: 420,
        overflowY: 'auto',
      }}
    >
      {cards.map((s, i) => {
        const t = TONE_STYLES[s.tone];
        return (
          <div
            key={i}
            style={{
              padding: '10px 12px',
              background: t.bg,
              border: `1px solid ${t.border}`,
              borderLeft: `3px solid ${t.ink}`,
              borderRadius: '0 3px 3px 0',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontFamily: 'var(--mono)',
                fontSize: 9.5,
                color: 'rgba(253,243,212,0.55)',
                marginBottom: 4,
              }}
            >
              <span style={{ color: t.ink, fontWeight: 600 }}>{s.source}</span>
              <span>{s.date}</span>
            </div>
            <div
              style={{
                fontFamily: 'var(--serif)',
                fontStyle: 'italic',
                fontSize: 12.5,
                color: '#FDF3D4',
                lineHeight: 1.5,
                marginBottom: 4,
              }}
            >
              {s.text}
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 6,
                fontFamily: 'var(--mono)',
                fontSize: 9.5,
                color: 'rgba(253,243,212,0.55)',
              }}
            >
              <span>{s.tag}{s.impact ? ` · ` : ''}{s.impact && (<span style={{ color: t.ink }}>→ {s.impact}</span>)}</span>
              {s.refAssetId && (
                <button
                  onClick={() => navigate(`/assets/${s.refAssetId}`)}
                  style={{ border: '1px solid rgba(255,200,87,0.35)', background: 'transparent', color: '#FFC857', borderRadius: 3, padding: '1px 6px', fontSize: 9.5, cursor: 'pointer' }}
                >
                  查看原资料 →
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
