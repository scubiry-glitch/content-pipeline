// War Room · 风险预演（CEO 房间标志 AI 功能 P5-4）
// 假设近期最重大的决策 6 个月后受挫：最可能的 3 个核心诱因 + 哪条被否方案其实更对 + 谁全程没发言。
// 数据：GET /api/v1/ceo/war-room/premortem

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { RoomAgendaAction, HeroQuestions, MeetingEvidence } from '../_shared/RoomHeroShared';
import { formatMeetingChip, isTestMeeting } from '../_shared/meetingTitle';
import { EmptyHint } from '../_shared/DataState';

interface Evidence { meetingId: string; title: string; date: string; note?: string }
interface Finding { kind: string; severity: 'high' | 'medium' | 'low'; text: string; evidence: Evidence[] }
interface FailureMode { title: string; cause: string; meetingId?: string }
interface CaseSummary {
  meetingId: string; meetingTitle: string; meetingDate: string;
  frictionScore: number; decisions: number; counterfactuals: number; tensions: number; silences: number;
}
interface Audit {
  headline: string | null;
  failureModes: FailureMode[];
  strongerRejected: string | null;
  questions: Array<{ q: string; finding: string }>;
  findings: Finding[];
  cases: CaseSummary[];
  windowWeeks: number;
  generatedAt: string;
  degraded: boolean;
}

const INK = '#F5D9D9';
const CRIMSON = '#D64545';
const PEACH = '#FFB89A';
const GOLD = '#D4A84B';
const MUTED = 'rgba(245,217,217,0.6)';

export function Premortem() {
  const navigate = useNavigate();
  const [audit, setAudit] = useState<Audit | null>(null);
  const [loading, setLoading] = useState(true);
  const [queued, setQueued] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    fetch('/api/v1/ceo/war-room/premortem')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setAudit(d?.audit ?? null))
      .catch(() => setAudit(null))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const rerun = async () => {
    setQueued(true);
    try {
      await fetch('/api/v1/ceo/war-room/premortem/run', {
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
      style={{ border: '1px solid rgba(214,69,69,0.55)', background: 'rgba(214,69,69,0.1)', color: PEACH, padding: '5px 12px', borderRadius: 3, fontSize: 12, cursor: queued ? 'default' : 'pointer', opacity: queued ? 0.6 : 1 }}
    >
      {queued ? '风险预演中…' : '重新预演'}
    </button>
  );

  if (loading && !audit) return <EmptyHint>加载中…</EmptyHint>;
  if (!audit) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <EmptyHint>还没有做过风险预演。每周自动运行，也可以现在手动触发。</EmptyHint>
        {rerunBtn}
      </div>
    );
  }

  return (
    <div style={{ color: INK }}>
      {audit.headline && (
        <p style={{ fontFamily: 'var(--serif)', fontSize: 21, lineHeight: 1.38, margin: '0 0 16px', fontWeight: 600, color: '#FFF0F0' }}>
          {audit.headline}
        </p>
      )}

      <div className="ceo-hero-actions">
        {audit.headline && <RoomAgendaAction slug="war-room" generatedAt={audit.generatedAt} />}
        {rerunBtn}
      </div>
      <HeroQuestions questions={audit.questions} />

      <details className="ceo-room-details">
        <summary>风险诱因与分歧会议</summary>
        <div className="ceo-findings-grid">
          {/* 左：3 个尖锐问题 + 确定性摩擦证据 */}
          <div style={{ minWidth: 0 }}>
            {audit.strongerRejected && (
              <div style={{ padding: '10px 12px', background: 'rgba(212,168,75,0.08)', border: '1px solid rgba(212,168,75,0.32)', borderLeft: `3px solid ${GOLD}`, borderRadius: '0 3px 3px 0', marginBottom: 14 }}>
                <div style={{ fontFamily: 'var(--mono)', fontSize: 10, color: GOLD, marginBottom: 4 }}>被否掉的方案里，哪条可能更对？</div>
                <div style={{ fontSize: 13, lineHeight: 1.55 }}>{audit.strongerRejected}</div>
              </div>
            )}
            {audit.findings.map((f, i) => (
              <div key={i} style={{ borderLeft: `3px solid ${f.severity === 'high' ? CRIMSON : GOLD}`, padding: '4px 0 4px 12px', marginBottom: 11 }}>
                <div style={{ fontSize: 13, lineHeight: 1.55, color: 'rgba(245,217,217,0.9)' }}>{f.text}</div>
                <MeetingEvidence evidence={f.evidence} />
              </div>
            ))}
          </div>

          {/* 右：6 个月后最可能的 3 个核心诱因 + 高分歧会议清单 */}
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 12, color: MUTED, marginBottom: 10 }}>
              假设 6 个月后受挫 · 最可能的 3 个核心诱因
            </div>
            {audit.failureModes.map((fm, i) => (
              <div key={i} style={{ padding: '10px 12px', background: 'rgba(214,69,69,0.07)', border: '1px solid rgba(214,69,69,0.28)', borderRadius: 4, marginBottom: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: PEACH, marginBottom: 3 }}>
                  #{i + 1} {fm.title}
                </div>
                <div style={{ fontSize: 12.5, lineHeight: 1.5, color: 'rgba(245,217,217,0.85)' }}>{fm.cause}</div>
              </div>
            ))}

            <div style={{ fontSize: 11.5, color: MUTED, margin: '12px 0 6px' }}>近 {audit.windowWeeks} 周高摩擦决策场</div>
            {audit.cases.filter(c => !isTestMeeting(c.meetingTitle)).map((c) => (
              <div key={c.meetingId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '5px 0', borderBottom: '1px solid rgba(214,69,69,0.14)', fontSize: 12 }}>
                <button
                  onClick={() => navigate(`/meeting/${c.meetingId}/a`)}
                  style={{ border: 'none', background: 'transparent', color: INK, cursor: 'pointer', textAlign: 'left', padding: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                >
                  {formatMeetingChip(c.meetingTitle, c.meetingDate)}
                </button>
                <span style={{ fontFamily: 'var(--mono)', fontSize: 10.5, color: MUTED, whiteSpace: 'nowrap' }}>
                  {c.counterfactuals}否 · {c.tensions}冲突 · {c.silences}沉默
                </span>
              </div>
            ))}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, gap: 8 }}>
              <span style={{ fontSize: 11, color: MUTED }}>
                {new Date(audit.generatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 预演
              </span>

            </div>
          </div>
        </div>
      </details>
    </div>
  );
}
