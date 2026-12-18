import { useState } from 'react';
import { meetingNotesApi, type ParticipantReviewCandidate, type SpeakerSuggestion } from '../../api/meetingNotes';

const button = {
  background: 'transparent',
  color: 'var(--accent)',
  fontSize: 12,
  border: '1px solid var(--line)',
  padding: '4px 8px',
  borderRadius: 6,
  cursor: 'pointer',
};
export function SpeakerAdvice({
  meetingId,
  participantId,
  sourceVersion,
  candidates,
  onReview,
}: {
  meetingId: string;
  participantId: string;
  sourceVersion?: string;
  candidates: ParticipantReviewCandidate[];
  onReview: (candidate: ParticipantReviewCandidate) => void;
}) {
  const [phase, setPhase] = useState<'idle' | 'confirm' | 'loading' | 'done' | 'error'>('idle');
  const [suggestions, setSuggestions] = useState<SpeakerSuggestion[]>([]);
  async function request() {
    if (!sourceVersion) return;
    setPhase('loading');
    try {
      const response = await meetingNotesApi.adviseSpeaker(meetingId, participantId, sourceVersion);
      setSuggestions(response.items);
      setPhase('done');
    } catch {
      setPhase('error');
    }
  }
  return (
    <div style={{ fontSize: 12, lineHeight: 1.65, marginTop: 6, color: 'var(--ink-2)', overflowWrap: 'anywhere' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        {candidates.length > 0 && <span>档案推荐</span>}
        {candidates.slice(0, 3).map((c) => (
          <button key={c.person.id} type="button" style={button} onClick={() => onReview(c)}>
            {c.person.canonicalName}
          </button>
        ))}
        {sourceVersion && phase !== 'confirm' && (
          <button type="button" style={button} disabled={phase === 'loading'} onClick={() => setPhase('confirm')}>
            {phase === 'loading' ? '正在比对发言…' : phase === 'done' ? '重新推荐' : '模型推荐'}
          </button>
        )}
      </div>
      {phase === 'confirm' && (
        <div style={{ marginTop: 6 }}>
          将向配置的模型发送本场发言片段、同一工作区其他会议的标题与相关片段，以及候选姓名和别名。仅本次使用，不自动绑定。
          <div>
            <button type="button" style={button} onClick={request}>
              确认发送并推荐
            </button>{' '}
            <button type="button" style={button} onClick={() => setPhase(suggestions.length ? 'done' : 'idle')}>
              取消
            </button>
          </div>
        </div>
      )}
      <div role="status">
        {phase === 'error' && '暂时无法推荐，请刷新后重试或手动确认。'}
        {phase === 'done' && !suggestions.length && '证据不足，暂不推荐。可手动查找档案。'}
      </div>
      {phase === 'done' &&
        suggestions.map((s) => (
          <div
            key={s.person.id}
            style={{ padding: '8px 10px', marginTop: 6, background: 'var(--paper-2)', borderRadius: 6 }}
          >
            <button
              type="button"
              style={button}
              onClick={() =>
                onReview({
                  person: { ...s.person, aliases: [], role: null, org: null, personKind: 'person' },
                  score: 0,
                  reasons: [s.reason, '疑点 · ' + s.caveat],
                })
              }
            >
              复核{s.person.canonicalName}
            </button>
            <div>{s.reason}</div>
            <div style={{ color: 'var(--ink-3)' }}>疑点 · {s.caveat}</div>
            <details>
              <summary style={{ cursor: 'pointer' }}>核对原文（{s.quotes.length}）</summary>
              {s.quotes.map((q, i) => (
                <div key={i} style={{ marginTop: 6 }}>
                  <b>
                    {q.title} · 第 {q.line} 行
                  </b>
                  <br />
                  {q.text}
                </div>
              ))}
            </details>
          </div>
        ))}
    </div>
  );
}
