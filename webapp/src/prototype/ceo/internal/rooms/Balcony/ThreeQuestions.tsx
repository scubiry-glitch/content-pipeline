// Balcony · 三个问题（CEO 房间标志 AI 功能 P5-6）
// 基于你的发言、异常沉默、反复重提的问题与自我承诺，只问你 3 个苏格拉底式问题，不给答案。
// 数据：GET /api/v1/ceo/balcony/three-questions

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { EmptyHint } from '../_shared/DataState';

interface Evidence { meetingId: string; title: string; date: string; note?: string }
interface Observation { kind: string; text: string; evidence: Evidence[] }
interface SocraticQuestion { label: string; question: string; anchor: string; meetingId?: string }
interface Audit {
  headline: string | null;
  ownerName: string;
  windowDays: number;
  questions: SocraticQuestion[];
  observations: Observation[];
  totals: { meetingsSpoken: number; silenceEvents: number; chronicQuestions: number; selfOpen: number; selfLate: number };
  generatedAt: string;
  degraded: boolean;
}

const GOLD = '#D9B88E';
const INK = '#E8DCC4';
const MUTED = 'rgba(232,220,196,0.6)';

export function ThreeQuestions() {
  const navigate = useNavigate();
  const [audit, setAudit] = useState<Audit | null>(null);
  const [loading, setLoading] = useState(true);
  const [queued, setQueued] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    fetch('/api/v1/ceo/balcony/three-questions')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setAudit(d?.audit ?? null))
      .catch(() => setAudit(null))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const rerun = async () => {
    setQueued(true);
    try {
      await fetch('/api/v1/ceo/balcony/three-questions/run', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force: true }),
      });
      window.setTimeout(() => { load(); setQueued(false); }, 25_000);
    } catch {
      setQueued(false);
    }
  };

  const rerunBtn = (
    <button
      onClick={rerun}
      disabled={queued}
      style={{ border: `1px solid rgba(217,184,142,0.5)`, background: 'rgba(217,184,142,0.06)', color: GOLD, padding: '5px 12px', borderRadius: 4, fontSize: 12, cursor: queued ? 'default' : 'pointer', opacity: queued ? 0.6 : 1 }}
    >
      {queued ? '静心整理中…' : '重新提问'}
    </button>
  );

  if (loading && !audit) return <EmptyHint>加载中…</EmptyHint>;
  if (!audit) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, textAlign: 'left' }}>
        <EmptyHint>本周的三个问题尚未生成。每周自动生成，也可以现在触发。</EmptyHint>
        {rerunBtn}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, textAlign: 'left' }}>
      {audit.headline && (
        <div style={{ fontFamily: 'var(--serif)', fontStyle: 'italic', fontSize: 17, color: GOLD, textAlign: 'center', marginBottom: 4 }}>
          “{audit.headline}”
        </div>
      )}

      {audit.questions.map((q, i) => (
        <div
          key={i}
          style={{
            padding: '20px 24px',
            background: 'rgba(217,184,142,0.04)',
            border: '1px solid rgba(217,184,142,0.2)',
            borderLeft: `2px solid ${GOLD}`,
            borderRadius: '0 6px 6px 0',
          }}
        >
          <div style={{ fontFamily: 'var(--mono)', fontSize: 10, color: GOLD, letterSpacing: '0.2em', textTransform: 'uppercase', opacity: 0.85, marginBottom: 6 }}>
            0{i + 1} · {q.label}
          </div>
          <div style={{ fontFamily: 'var(--serif)', fontStyle: 'italic', fontSize: 18, color: INK, lineHeight: 1.55, marginBottom: 10 }}>
            {q.question}
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, fontSize: 12.5, color: MUTED, lineHeight: 1.6 }}>
            <span>{q.anchor}</span>
            {q.meetingId && (
              <button
                onClick={() => navigate(`/meeting/${q.meetingId}/a`)}
                style={{ border: '1px solid rgba(217,184,142,0.35)', background: 'transparent', color: GOLD, borderRadius: 3, padding: '2px 8px', fontSize: 11, cursor: 'pointer', whiteSpace: 'nowrap' }}
              >
                回看原会议 →
              </button>
            )}
          </div>
        </div>
      ))}

      {audit.observations.length > 0 && (
        <div style={{ padding: '14px 18px', background: 'rgba(217,184,142,0.025)', border: '1px solid rgba(217,184,142,0.14)', borderRadius: 6 }}>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 10, color: MUTED, letterSpacing: '0.18em', marginBottom: 8 }}>
            事实锚点 · {audit.ownerName} · 近 {audit.windowDays} 天（发言 {audit.totals.meetingsSpoken} 场 · 重提未决 {audit.totals.chronicQuestions} 项 · 在途承诺 {audit.totals.selfOpen} 条）
          </div>
          {audit.observations.map((obs, idx) => (
            <div key={idx} style={{ marginBottom: 8 }}>
              <div style={{ fontSize: 12.5, color: 'rgba(232,220,196,0.82)', lineHeight: 1.55 }}>{obs.text}</div>
              {obs.evidence.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 5 }}>
                  {obs.evidence.map((e) => (
                    <button
                      key={e.meetingId}
                      onClick={() => navigate(`/meeting/${e.meetingId}/a`)}
                      title={e.note ? `${e.title}\n${e.note}` : e.title}
                      style={{ border: '1px solid rgba(217,184,142,0.28)', background: 'rgba(217,184,142,0.05)', color: GOLD, borderRadius: 3, padding: '1px 7px', fontSize: 11, cursor: 'pointer', maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {e.date.slice(5)} {e.title}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: MUTED }}>
        <span>
          {new Date(audit.generatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 生成 · 只问不答
        </span>
        {rerunBtn}
      </div>
    </div>
  );
}
