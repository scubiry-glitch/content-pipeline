import { EnqueueRunButton } from '../../shared/EnqueueRunButton';
// Balcony · 三个问题（CEO 房间标志 AI 功能 P5-6）
// 基于你的发言、异常沉默、反复重提的问题、往周反思与自我承诺，只问你 3 个苏格拉底式问题，不给答案。
// 数据：GET /api/v1/ceo/balcony/three-questions
// P6.16 清净：首屏只有一句开场 + 三个问题；回答框就地展开在所选问题下；事实锚点、每周事实提示、重新提问等收进「依据」折叠

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { RoomAgendaAction, MeetingEvidence } from '../_shared/RoomHeroShared';
import { EmptyHint, LoadError, loadErrorText, readRoomJson } from '../_shared/DataState';
import { FindingActions, mutedStyle, useFindingStates } from '../_shared/FindingActions';

interface Evidence { meetingId: string; title: string; date: string; note?: string }
interface Observation { kind: string; text: string; evidence: Evidence[]; key?: string }
export interface SocraticQuestionView { label: string; question: string; anchor: string; meetingId?: string }
export interface ThreeQuestionsAuditView {
  headline: string | null;
  ownerName: string;
  ownerSource?: 'configured' | 'inferred' | 'none';
  windowDays: number;
  questions: SocraticQuestionView[];
  observations: Observation[];
  totals: {
    meetingsSpoken: number;
    silenceEvents: number;
    chronicQuestions: number;
    selfOpen: number;
    selfLate: number;
    backlogOpen?: number;
    statusUnmaintained?: boolean;
  };
  generatedAt: string;
  degraded: boolean;
}

const GOLD = '#D9B88E';
const INK = '#E8DCC4';
const MUTED = 'rgba(232,220,196,0.6)';

interface Props {
  onAuditLoaded?: (audit: ThreeQuestionsAuditView | null) => void;
  selectedIndex?: number | null;
  onSelectQuestion?: (index: number) => void;
  /** 就地展开在所选问题下的回答框 */
  composer?: ReactNode;
  /** 折叠「依据」里额外放的内容（每周事实提示） */
  basisExtra?: ReactNode;
}

export function ThreeQuestions({ onAuditLoaded, selectedIndex, onSelectQuestion, composer, basisExtra }: Props) {
  const navigate = useNavigate();
  const [audit, setAudit] = useState<ThreeQuestionsAuditView | null>(null);
  const findingStates = useFindingStates('balcony');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    fetch('/api/v1/ceo/balcony/three-questions')
      .then(readRoomJson)
      .then((d) => {
        const next = (d?.audit ?? null) as ThreeQuestionsAuditView | null;
        setAudit(next);
        onAuditLoaded?.(next);
      })
      .catch((e) => {
        setLoadError(loadErrorText(e));
        onAuditLoaded?.(null);
      })
      .finally(() => setLoading(false));
  }, [onAuditLoaded]);
  useEffect(load, [load]);

  const rerunBtn = <EnqueueRunButton axis="balcony-three-questions" endpoint="/api/v1/ceo/balcony/three-questions/run" scopeKind="library" metadata={{ force: true }} label="重新提问" productName="三个问题" onCompleted={load} />;

  if (loading && !audit) return <EmptyHint>加载中…</EmptyHint>;
  if (loadError && !audit) return <LoadError what="三个问题报告" reason={loadError} onRetry={load} />;
  if (!audit) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, textAlign: 'left' }}>
        <EmptyHint>暂无三个问题报告。需要本工作区的个人发言、重提问题或承诺。</EmptyHint>
        {rerunBtn}
      </div>
    );
  }
  const generated = new Date(audit.generatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, textAlign: 'left' }}>
      {audit.headline && (
        <div style={{ fontFamily: 'var(--serif)', fontStyle: 'italic', fontSize: 16, color: GOLD, textAlign: 'center', margin: '0 0 6px', opacity: 0.9 }}>
          “{audit.headline}”
        </div>
      )}

      {audit.questions.map((q, i) => {
        const isSelected = selectedIndex === i;
        return (
          <div
            key={i}
            style={{
              padding: '20px 24px',
              background: isSelected ? 'rgba(217,184,142,0.1)' : 'rgba(217,184,142,0.04)',
              border: `1px solid ${isSelected ? 'rgba(217,184,142,0.55)' : 'rgba(217,184,142,0.2)'}`,
              borderLeft: `2px solid ${GOLD}`,
              borderRadius: '0 6px 6px 0',
              transition: 'background 150ms ease, border-color 150ms ease',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <div style={{ fontFamily: 'var(--mono)', fontSize: 10, color: GOLD, letterSpacing: '0.2em', textTransform: 'uppercase', opacity: 0.85 }}>
                0{i + 1} · {q.label}
              </div>
              {onSelectQuestion && (
                <button
                  type="button"
                  onClick={() => onSelectQuestion(i)}
                  style={{
                    border: `1px solid ${isSelected ? GOLD : 'rgba(217,184,142,0.32)'}`,
                    background: isSelected ? 'rgba(217,184,142,0.18)' : 'transparent',
                    color: GOLD,
                    borderRadius: 3,
                    padding: '2px 9px',
                    fontSize: 11,
                    cursor: 'pointer',
                  }}
                >
                  {isSelected ? '正在回应此题' : '回应这一个'}
                </button>
              )}
            </div>
            <div style={{ fontFamily: 'var(--serif)', fontStyle: 'italic', fontSize: 17, color: INK, lineHeight: 1.55, marginBottom: 6 }}>
              {q.question}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, fontSize: 12, color: MUTED, lineHeight: 1.5 }}>
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={q.anchor}>{q.anchor}</span>
              {q.meetingId && (
                <button
                  onClick={() => navigate(`/meeting/${q.meetingId}/a`)}
                  style={{ border: '1px solid rgba(217,184,142,0.35)', background: 'transparent', color: GOLD, borderRadius: 3, padding: '2px 8px', fontSize: 11, cursor: 'pointer', whiteSpace: 'nowrap' }}
                >
                  回看原会议 →
                </button>
              )}
            </div>
            {isSelected && composer && <div style={{ marginTop: 12 }}>{composer}</div>}
          </div>
        );
      })}

      <details className="balcony-basis">
        <summary>依据 · {generated} 生成 · 只问不答</summary>
        <div className="ceo-hero-actions" style={{ margin: '10px 0' }}>
          {audit.headline && <RoomAgendaAction slug="balcony" generatedAt={audit.generatedAt} />}
          {rerunBtn}
        </div>
        {basisExtra}
      {audit.observations.length > 0 && (
        <div style={{ padding: '14px 18px', marginTop: 10, background: 'rgba(217,184,142,0.025)', border: '1px solid rgba(217,184,142,0.14)', borderRadius: 6 }}>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 10, color: MUTED, letterSpacing: '0.16em', marginBottom: 8 }}>
            事实锚点 · {audit.ownerName}
            {audit.ownerSource === 'configured' ? '（已设定）' : audit.ownerSource === 'inferred' ? '（自动推断）' : ''}
            {' · '}近 {audit.windowDays} 天（发言 {audit.totals.meetingsSpoken} 场 · 重提未决 {audit.totals.chronicQuestions} 项
            {audit.totals.statusUnmaintained
              ? ` · 窗口内新承诺 ${audit.totals.selfOpen} 条`
              : ` · 在途承诺 ${audit.totals.selfOpen} 条`}
            ）
          </div>
          {audit.observations.map((obs, idx) => (
            <div key={obs.key ?? idx} style={{ marginBottom: 8, ...mutedStyle(Boolean(obs.key && findingStates.states.has(obs.key))) }}>
              <div style={{ fontSize: 12.5, color: 'rgba(232,220,196,0.82)', lineHeight: 1.55 }}>{obs.text}</div>
              <MeetingEvidence evidence={obs.evidence} />
              <FindingActions findingKey={obs.key} state={obs.key ? findingStates.states.get(obs.key) : undefined} onSet={findingStates.set} color="rgba(232,220,196,0.6)" />
            </div>
          ))}
        </div>
      )}
      </details>
    </div>
  );
}
