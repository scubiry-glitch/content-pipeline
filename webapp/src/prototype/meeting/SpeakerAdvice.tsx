import { useState } from 'react';
import { disclosure, useSpeakerAdvice } from './BatchSpeakerAdvice';
import { type ParticipantReviewCandidate, type SpeakerClue } from '../../api/meetingNotes';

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
  clues = [],
  onReview,
}: {
  meetingId: string;
  participantId: string;
  sourceVersion?: string;
  candidates: ParticipantReviewCandidate[];
  clues?: SpeakerClue[];
  onReview: (candidate: ParticipantReviewCandidate) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const { phase, busy, suggestions, request, response } = useSpeakerAdvice(
    meetingId,
    participantId,
    sourceVersion,
  );
  return (
    <div style={{ fontSize: 12, lineHeight: 1.65, marginTop: 6, color: 'var(--ink-2)', overflowWrap: 'anywhere' }}>
      {clues.length > 0 && (
        <div style={{ background: 'var(--paper-2)', padding: '7px 10px', borderRadius: 6, marginBottom: 6 }}>
          <b>本场姓名线索</b> · 发言归属待核
          {clues.map((c) => (
            <details key={c.name + c.kind}>
              <summary style={{ cursor: 'pointer' }}>
                <strong>{c.name}</strong>
                {c.related && (
                  <>
                    {' '}
                    · 同日署名待核 <b>{c.related.name}</b>
                  </>
                )}{' '}
                · {c.kind === 'attendance' ? '已确认出席' : (c.reason ?? '点名后接话，按原稿用字')} · 查看原话
              </summary>
              {c.quotes.map((q) => (
                <div key={q.line}>
                  第 {q.line} 行 · {q.target ? '当前编号' : '其他发言人'} · {q.text}
                </div>
              ))}
              {c.related && (
                <div style={{ marginTop: 5 }}>
                  <a href={'/meeting/' + encodeURIComponent(c.related.meetingId) + '/c?tab=people'}>
                    {c.related.title}
                  </a>
                  <div>
                    第 {c.related.line} 行 · {c.related.name} · {c.related.text}
                  </div>
                  共同提到“{c.related.term}”，同姓和议题相同仍需核实身份。
                </div>
              )}
            </details>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        {candidates.length > 0 && <span>档案推荐</span>}
        {candidates.slice(0, 3).map((c) => (
          <button key={c.person.id} type="button" style={button} onClick={() => onReview(c)}>
            {c.person.canonicalName}{c.attendanceRecorded ? ' · 已登记参会' : c.attendanceOnly && ' · 仅出席'}
          </button>
        ))}
        {sourceVersion && (!confirm || busy) && (
          <button type="button" style={button} disabled={busy} onClick={() => setConfirm(true)}>
            {phase === 'queued'
              ? '等待推荐…'
              : phase === 'loading'
                ? '三轮推断中…'
                : phase === 'done'
                  ? '重新推荐'
                  : '模型推荐'}
          </button>
        )}
      </div>
      {confirm && !busy && (
        <div style={{ marginTop: 6 }}>
          {disclosure}
          <div>
            <button
              type="button"
              style={button}
              onClick={() => {
                setConfirm(false);
                return request();
              }}
            >
              确认发送并推荐
            </button>{' '}
            <button type="button" style={button} onClick={() => setConfirm(false)}>
              取消
            </button>
          </div>
        </div>
      )}
      <div role="status">
        {phase === 'error' && '暂时无法推荐，请刷新后重试或手动确认。'}
        {phase === 'done' &&
          (response?.modelCalled === false ? (
            '没有检索到可核对的候选档案，未调用模型。'
          ) : (
            <>
              {response?.modelCalled === true && '模型已返回'}
              {!suggestions.length &&
                (response?.outcome === 'filtered' ? ' · 候选未通过校验或反证复核。' : ' · 暂未识别身份。')}
              {response?.rounds && (
                <div style={{ marginTop: 6 }}>
                  <div>
                    <b>1 · 本场发言</b> {response.rounds.profile}
                  </div>
                  <div>
                    <b>2 · 跨场核对</b>{' '}
                    {response.rounds.historyCount
                      ? '参考了 ' + response.rounds.historyCount + ' 场会议的相关片段'
                      : '未找到相关历史片段'}
                  </div>
                  <div>
                    <b>3 · 反证复核</b> {response.rounds.review}
                  </div>
                  {response.rounds.counterexamples.map((q, i) => (
                    <div key={i} style={{ color: 'var(--ink-3)' }}>
                      本人原话待核 · 第 {q.line} 行 · {q.text}
                    </div>
                  ))}
                </div>
              )}
              {!response?.rounds && response?.assessment && <div>{response.assessment}</div>}
              {response?.examples?.map((q) => (
                <div key={q.line} style={{ color: 'var(--ink-3)' }}>
                  第 {q.line} 行 · {q.text}
                </div>
              ))}
            </>
          ))}
      </div>
      {phase === 'done' &&
        suggestions.map((s) => (
          <div
            key={'person' in s ? s.person.id : 'lead-' + (s.name || s.role)}
            style={{ padding: '8px 10px', marginTop: 6, background: 'var(--paper-2)', borderRadius: 6 }}
          >
            {s.tier && (
              <div
                style={{
                  fontWeight: 600,
                  color: s.tier === 'high' ? 'var(--accent)' : 'var(--ink-2)',
                  marginBottom: 4,
                }}
              >
                {{ high: '高可信 · 请人工复核', medium: '中可信 · 姓名待核', low: '低可信 · 仅供追查' }[s.tier]}
              </div>
            )}
            {'person' in s ? (
              s.tier === 'medium' ? (
                <strong>{s.person.canonicalName}</strong>
              ) : (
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
              )
            ) : (
              <>
                <b>{s.name || s.role}</b> · {s.name ? '称呼待核' : '职责推断'}
                {s.name && s.role && <div>{s.role}</div>}
                <div>未关联档案，可通过「确认」手动查找或新建。</div>
              </>
            )}
            <div>{s.reason}</div>
            <div style={{ color: 'var(--ink-3)' }}>疑点 · {s.caveat}</div>
            {'person' in s && s.verify && (
              <div>
                <b>下一步核实</b> · {s.verify}
              </div>
            )}
            <details>
              <summary style={{ cursor: 'pointer' }}>核对原文（{s.quotes.length}）</summary>
              {s.quotes.map((q, i) => (
                <div key={i} style={{ marginTop: 6 }}>
                  <b>
                    {q.title} · 第 {q.line} 行{q.target ? ' · 本人' : q.speaker ? ' · ' + q.speaker : ''}
                    {q.confirmedName && ' · 已确认 ' + q.confirmedName}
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
