// Tower · 拖延的形状（CEO 房间标志 AI 功能 P5-3）
// 规则统计承诺账本结构性病根（无死线 / 单点过载 / 未点名 / 逾期聚类 / 销账断层）+ 1 次模型归因提问。
// 数据：GET /api/v1/ceo/tower/delay-shape

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { EmptyHint } from '../_shared/DataState';

interface Evidence { meetingId: string; title: string; date: string; note?: string }
interface Finding { kind: string; severity: 'high' | 'medium' | 'low'; text: string; evidence: Evidence[] }
interface OwnerHotspot { owner: string; total: number; lateOrRisk: number; noDue: number; isSpeakerPlaceholder: boolean }
interface Audit {
  headline: string | null;
  questions: Array<{ q: string; finding: string }>;
  findings: Finding[];
  totals: {
    total: number; open: number; done: number; late: number; atRisk: number;
    noDue: number; noDueShare: number; unownedOrSpeaker: number; unownedShare: number; slippedEdges: number;
  };
  rootCause: { inMeetingShare: number; postMeetingShare: number; verdict: 'in_meeting' | 'post_meeting' | 'mixed' };
  ownerHotspots: OwnerHotspot[];
  generatedAt: string;
  degraded: boolean;
}

const INK = '#E8EFF2';
const TEAL = '#5FA39E';
const AMBER = '#C49B4D';
const RED = '#C46A50';
const MUTED = 'rgba(232,239,242,0.6)';
const pct = (x: number) => `${Math.round((x ?? 0) * 100)}%`;

export function DelayShape() {
  const navigate = useNavigate();
  const [audit, setAudit] = useState<Audit | null>(null);
  const [loading, setLoading] = useState(true);
  const [queued, setQueued] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    fetch('/api/v1/ceo/tower/delay-shape')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setAudit(d?.audit ?? null))
      .catch(() => setAudit(null))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const rerun = async () => {
    setQueued(true);
    try {
      await fetch('/api/v1/ceo/tower/delay-shape/run', {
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
      style={{ border: `1px solid rgba(95,163,158,0.55)`, background: 'rgba(95,163,158,0.08)', color: TEAL, padding: '5px 12px', borderRadius: 3, fontSize: 12, cursor: queued ? 'default' : 'pointer', opacity: queued ? 0.6 : 1 }}
    >
      {queued ? '诊断中，约 15 秒…' : '重新诊断'}
    </button>
  );

  if (loading && !audit) return <EmptyHint>加载中…</EmptyHint>;
  if (!audit) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <EmptyHint>还没有诊断过拖延结构。每周自动运行，也可以现在手动触发。</EmptyHint>
        {rerunBtn}
      </div>
    );
  }

  const maxOwner = Math.max(...audit.ownerHotspots.map((o) => o.total), 1);
  const verdictLabel = audit.rootCause.verdict === 'in_meeting'
    ? '根因主要在会上（不定死线 / 不点名）'
    : audit.rootCause.verdict === 'post_meeting'
      ? '根因主要在会后（有死线仍滑坡）'
      : '会上与会后双重失守';

  return (
    <div style={{ color: INK }}>
      {audit.headline && (
        <p style={{ fontFamily: 'var(--serif)', fontSize: 21, lineHeight: 1.38, margin: '0 0 16px', fontWeight: 600 }}>
          {audit.headline}
        </p>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1.2fr) minmax(0,1fr)', gap: 24 }}>
        {/* 左：3 个尖锐问题 + 结构性发现 */}
        <div style={{ minWidth: 0 }}>
          {audit.questions.length > 0 && (
            <ol style={{ margin: '0 0 18px', paddingLeft: 20 }}>
              {audit.questions.map((q, i) => (
                <li key={i} style={{ fontSize: 14.5, lineHeight: 1.62, marginBottom: 8 }}>{q.q}</li>
              ))}
            </ol>
          )}
          {audit.degraded && <div style={{ fontSize: 12, color: MUTED, marginBottom: 10 }}>本次提问生成降级，仅展示承诺账本规则统计。</div>}
          {audit.findings.map((f, i) => (
            <div key={i} style={{ borderLeft: `3px solid ${f.severity === 'high' ? RED : AMBER}`, padding: '4px 0 4px 12px', marginBottom: 12 }}>
              <div style={{ fontSize: 13, lineHeight: 1.58, color: 'rgba(232,239,242,0.9)' }}>{f.text}</div>
              {f.evidence.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                  {f.evidence.map((e) => (
                    <button
                      key={e.meetingId}
                      onClick={() => navigate(`/meeting/${e.meetingId}/a`)}
                      title={e.note ? `${e.title}\n承诺：${e.note}` : e.title}
                      style={{ border: '1px solid rgba(95,163,158,0.35)', background: 'rgba(95,163,158,0.08)', color: '#BFE4E1', borderRadius: 3, padding: '2px 8px', fontSize: 11.5, cursor: 'pointer', maxWidth: 250, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {e.date.slice(5)} {e.title}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>

        {/* 右：拖延结构条 + 责任人负载 */}
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 12, color: MUTED, marginBottom: 10 }}>
            共 {audit.totals.total} 条承诺 · 无死线 {pct(audit.totals.noDueShare)} · 逾期/风险 {audit.totals.late + audit.totals.atRisk} 条 · {verdictLabel}
          </div>

          <div style={{ display: 'flex', height: 8, borderRadius: 4, overflow: 'hidden', marginBottom: 14, background: 'rgba(232,239,242,0.1)' }}>
            <div style={{ width: `${pct(audit.rootCause.inMeetingShare)}`, background: AMBER }} title={`会上缺口 ${pct(audit.rootCause.inMeetingShare)}`} />
            <div style={{ width: `${pct(audit.rootCause.postMeetingShare)}`, background: RED }} title={`会后滑坡 ${pct(audit.rootCause.postMeetingShare)}`} />
          </div>

          {audit.ownerHotspots.slice(0, 6).map((o) => (
            <div key={o.owner} style={{ marginBottom: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, gap: 8 }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  <span style={{ color: o.isSpeakerPlaceholder ? RED : TEAL, fontWeight: 600, marginRight: 6, fontSize: 11 }}>
                    {o.isSpeakerPlaceholder ? '未具名' : '责任人'}
                  </span>
                  {o.owner}
                </span>
                <span style={{ fontFamily: 'var(--mono)', fontSize: 11, color: MUTED, whiteSpace: 'nowrap' }}>
                  {o.total} 条 · 逾期/风险 {o.lateOrRisk}
                </span>
              </div>
              <div style={{ height: 5, background: 'rgba(232,239,242,0.1)', borderRadius: 3, marginTop: 3 }}>
                <div style={{ width: `${(o.total / maxOwner) * 100}%`, height: '100%', background: o.lateOrRisk >= 5 ? RED : o.isSpeakerPlaceholder ? AMBER : TEAL, borderRadius: 3 }} />
              </div>
            </div>
          ))}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, gap: 8 }}>
            <button
              onClick={() => navigate('/ceo/internal/ceo/planning')}
              style={{ border: '1px solid rgba(196,155,77,0.45)', background: 'rgba(196,155,77,0.08)', color: '#F3D27A', padding: '5px 10px', borderRadius: 3, fontSize: 11.5, cursor: 'pointer' }}
            >
              去规划台一键清理 →
            </button>
            {rerunBtn}
          </div>
        </div>
      </div>
    </div>
  );
}
