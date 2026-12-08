// Compass · ③ 漂移雷达
// 仅主区域展示近 4 周更新过的漂移；更早的历史条目折叠收起并标注具体日期，支持一键归档。

import { useState } from 'react';
import { DRIFT_CARDS, type DriftCard } from './_compassFixtures';

export interface DriftRadarCard extends DriftCard {
  id?: string;
  updatedAt?: string | null;
}

interface Props {
  cards?: DriftRadarCard[];
  historicalCards?: DriftRadarCard[];
  onArchive?: (id: string, name: string) => Promise<void> | void;
}

export function DriftRadar({ cards = DRIFT_CARDS, historicalCards = [], onArchive }: Props) {
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const doArchive = async (id: string, name: string) => {
    if (!onArchive) return;
    setBusyId(id);
    try {
      await onArchive(id, name);
      setConfirmId(null);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {cards.length === 0 ? (
        <div style={{ fontSize: 12.5, color: 'rgba(26,46,61,0.58)', fontStyle: 'italic', padding: '6px 0' }}>
          近 4 周没有新增或活跃的战略漂移。
        </div>
      ) : (
        cards.map((c, i) => (
          <div
            key={c.id ?? i}
            style={{
              padding: '11px 13px',
              background: c.warn ? 'rgba(184,147,72,0.05)' : 'rgba(176,90,74,0.05)',
              border: '1px solid #D8CFBF',
              borderLeft: `3px solid ${c.warn ? '#B89348' : '#B05A4A'}`,
              borderRadius: '0 3px 3px 0',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'baseline',
                gap: 8,
                marginBottom: 5,
              }}
            >
              <span
                style={{
                  fontFamily: 'var(--serif)',
                  fontStyle: 'italic',
                  fontSize: 13.5,
                  color: '#1A2E3D',
                }}
              >
                {c.name}
              </span>
              <span
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: 10.5,
                  color: c.warn ? '#B89348' : '#B05A4A',
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                }}
              >
                {c.updatedAt ? `${c.updatedAt} · ` : ''}
                {c.delta}
              </span>
            </div>
            <div
              style={{
                fontSize: 11.5,
                color: 'rgba(26,46,61,0.62)',
                lineHeight: 1.55,
              }}
            >
              {c.text}
            </div>
          </div>
        ))
      )}

      {historicalCards.length > 0 && (
        <details style={{ marginTop: 4, fontSize: 12, color: 'rgba(26,46,61,0.65)' }}>
          <summary style={{ cursor: 'pointer', fontFamily: 'var(--mono)', fontSize: 11, color: '#6E675C' }}>
            查看 {historicalCards.length} 条 4 周前的历史漂移记录
          </summary>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
            {historicalCards.map((c, i) => (
              <div
                key={c.id ?? i}
                style={{
                  padding: '8px 10px',
                  background: 'rgba(26,46,61,0.03)',
                  border: '1px dashed #D8CFBF',
                  borderRadius: 3,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12, color: '#1A2E3D' }}>
                    {c.name}{' '}
                    <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: '#8A8170' }}>
                      · {c.updatedAt ?? '更早'}
                    </span>
                  </div>
                  <div style={{ fontSize: 11, color: 'rgba(26,46,61,0.55)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {c.text}
                  </div>
                </div>
                {c.id && onArchive && (
                  confirmId === c.id ? (
                    <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                      <button
                        type="button"
                        disabled={busyId === c.id}
                        onClick={() => void doArchive(c.id!, c.name)}
                        style={{ padding: '2px 7px', fontSize: 10.5, borderRadius: 3, border: '1px solid #B05A4A', background: '#B05A4A', color: '#fff', cursor: 'pointer' }}
                      >
                        确认归档
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmId(null)}
                        style={{ padding: '2px 7px', fontSize: 10.5, borderRadius: 3, border: '1px solid #C8BCA8', background: '#fff', color: '#1A2E3D', cursor: 'pointer' }}
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmId(c.id!)}
                      style={{ padding: '2px 8px', fontSize: 10.5, borderRadius: 3, border: '1px solid #C8BCA8', background: '#fff', color: '#6E675C', cursor: 'pointer', flexShrink: 0 }}
                    >
                      归档
                    </button>
                  )
                )}
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
