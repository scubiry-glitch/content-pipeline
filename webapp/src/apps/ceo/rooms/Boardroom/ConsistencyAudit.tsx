// Boardroom · 口径一致性审查（CEO 房间标志 AI 功能 P5-5）
// 对照上次董事会简报 / 决策沿革 / 董事反复关切 / 逾期承诺，指出前后对不上的口径与最可能被追问的一句。
// 数据：GET /api/v1/ceo/boardroom/consistency

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { EmptyHint } from '../_shared/DataState';

interface Evidence { meetingId: string; title: string; date: string; note?: string }
interface Finding { kind: string; severity: 'high' | 'medium' | 'low'; text: string; evidence: Evidence[] }
interface Mismatch { topic: string; saidBefore: string; realityNow: string }
interface Audit {
  headline: string | null;
  mismatches: Mismatch[];
  toughestSentence: { director: string; quote: string } | null;
  questions: Array<{ q: string; finding: string }>;
  findings: Finding[];
  totals: {
    latestSession: string | null;
    repeatedConcerns: number;
    supersededDecisions: number;
    lateCommitments: number;
  };
  generatedAt: string;
  degraded: boolean;
}

const INK = '#F0E8D6';
const GOLD = '#D4A84B';
const RED = '#C46A50';
const MUTED = 'rgba(240,232,214,0.6)';

export function ConsistencyAudit() {
  const navigate = useNavigate();
  const [audit, setAudit] = useState<Audit | null>(null);
  const [loading, setLoading] = useState(true);
  const [queued, setQueued] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    fetch('/api/v1/ceo/boardroom/consistency')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setAudit(d?.audit ?? null))
      .catch(() => setAudit(null))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const rerun = async () => {
    setQueued(true);
    try {
      await fetch('/api/v1/ceo/boardroom/consistency/run', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force: true }),
      });
      window.setTimeout(() => { load(); setQueued(false); }, 30_000);
    } catch {
      setQueued(false);
    }
  };

  const rerunBtn = (
    <button
      onClick={rerun}
      disabled={queued}
      style={{ border: '1px solid rgba(212,168,75,0.55)', background: 'rgba(212,168,75,0.08)', color: GOLD, padding: '5px 12px', borderRadius: 3, fontSize: 12, cursor: queued ? 'default' : 'pointer', opacity: queued ? 0.6 : 1 }}
    >
      {queued ? '口径核查中…' : '重新审查'}
    </button>
  );

  if (loading && !audit) return <EmptyHint>加载中…</EmptyHint>;
  if (!audit) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <EmptyHint>还没有做过口径一致性审查。每周自动运行，也可以现在手动触发。</EmptyHint>
        {rerunBtn}
      </div>
    );
  }

  return (
    <div style={{ color: INK }}>
      {audit.headline && (
        <p style={{ fontFamily: 'var(--serif)', fontSize: 21, lineHeight: 1.38, margin: '0 0 16px', fontWeight: 600, color: '#FFF7E4' }}>
          {audit.headline}
        </p>
      )}

      {audit.toughestSentence && (
        <div style={{ padding: '12px 16px', background: 'rgba(196,106,80,0.1)', border: '1px solid rgba(196,106,80,0.4)', borderLeft: `3px solid ${RED}`, borderRadius: '0 4px 4px 0', marginBottom: 18 }}>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 10, color: '#FFB89A', marginBottom: 4 }}>
            最可能被当场追问的一句 · {audit.toughestSentence.director}
          </div>
          <div style={{ fontFamily: 'var(--serif)', fontStyle: 'italic', fontSize: 15.5, lineHeight: 1.55, color: '#FFF7E4' }}>
            “{audit.toughestSentence.quote}”
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1.15fr) minmax(0,1fr)', gap: 24 }}>
        {/* 左：3 个上会前自问 + 确定性事实发现 */}
        <div style={{ minWidth: 0 }}>
          {audit.questions.length > 0 && (
            <ol style={{ margin: '0 0 16px', paddingLeft: 20 }}>
              {audit.questions.map((q, i) => (
                <li key={i} style={{ fontSize: 14.5, lineHeight: 1.62, marginBottom: 8 }}>{q.q}</li>
              ))}
            </ol>
          )}
          {audit.findings.map((f, i) => (
            <div key={i} style={{ borderLeft: `3px solid ${f.severity === 'high' ? RED : GOLD}`, padding: '4px 0 4px 12px', marginBottom: 11 }}>
              <div style={{ fontSize: 13, lineHeight: 1.55, color: 'rgba(240,232,214,0.9)' }}>{f.text}</div>
              {f.evidence.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                  {Array.from(new Map(f.evidence.map((ev) => [ev.meetingId, ev])).values()).map((e, eIdx) => (
                    <button
                      key={`${e.meetingId}-${eIdx}`}
                      onClick={() => navigate(`/meeting/${e.meetingId}/a`)}
                      title={e.note ? `${e.title}\n${e.note}` : e.title}
                      style={{ border: '1px solid rgba(212,168,75,0.35)', background: 'rgba(212,168,75,0.06)', color: '#F3D27A', borderRadius: 3, padding: '2px 8px', fontSize: 11.5, cursor: 'pointer', maxWidth: 250, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {e.date.slice(5)} {e.title}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>

        {/* 右：3 处前后口径错位 */}
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 12, color: MUTED, marginBottom: 10 }}>
            口径错位对照 · {audit.totals.latestSession ?? '最新简报'} · 高频未结关切 {audit.totals.repeatedConcerns} 项
          </div>
          {audit.mismatches.map((m, i) => (
            <div key={i} style={{ padding: '10px 12px', background: 'rgba(212,168,75,0.06)', border: '1px solid rgba(212,168,75,0.24)', borderRadius: 4, marginBottom: 9 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: GOLD, marginBottom: 5 }}>{m.topic}</div>
              <div style={{ fontSize: 12, lineHeight: 1.5, color: 'rgba(240,232,214,0.72)', marginBottom: 4 }}>
                <span style={{ color: MUTED }}>旧口径/关切：</span>{m.saidBefore}
              </div>
              <div style={{ fontSize: 12, lineHeight: 1.5, color: '#FFB89A' }}>
                <span style={{ color: RED }}>当前现实：</span>{m.realityNow}
              </div>
            </div>
          ))}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, gap: 8 }}>
            <span style={{ fontSize: 11, color: MUTED }}>
              {new Date(audit.generatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 审查
            </span>
            {rerunBtn}
          </div>
        </div>
      </div>
    </div>
  );
}
