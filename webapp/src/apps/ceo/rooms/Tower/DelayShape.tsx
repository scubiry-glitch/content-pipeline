import { EnqueueRunButton } from '../../shared/EnqueueRunButton';
// Tower · 拖延的形状（CEO 房间标志 AI 功能 P5-3）
// 规则统计承诺账本结构性病根（无死线 / 单点过载 / 未点名 / 逾期聚类 / 销账断层）+ 1 次模型归因提问。
// 数据：GET /api/v1/ceo/tower/delay-shape

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { RoomAgendaAction, HeroQuestions, MeetingEvidence } from '../_shared/RoomHeroShared';
import { EmptyHint } from '../_shared/DataState';
import { FindingActions, mutedStyle, useFindingStates } from '../_shared/FindingActions';

interface Evidence { meetingId: string; title: string; date: string; note?: string }
interface Finding { kind: string; severity: 'high' | 'medium' | 'low'; text: string; evidence: Evidence[]; key?: string }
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

/** headlineAbove：结论与纳入议程已在房间顶部横条显示（P6.11 图优先），这里不再重复 */
export function DelayShape({ headlineAbove = false }: { headlineAbove?: boolean } = {}) {
  const navigate = useNavigate();
  const [audit, setAudit] = useState<Audit | null>(null);
  const findingStates = useFindingStates('tower');
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    fetch('/api/v1/ceo/tower/delay-shape')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setAudit(d?.audit ?? null))
      .catch(() => setAudit(null))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const rerunBtn = <EnqueueRunButton axis="tower-delay-shape" endpoint="/api/v1/ceo/tower/delay-shape/run" scopeKind="library" metadata={{ force: true }} label="重新诊断" productName="拖延诊断" onCompleted={load} />;

  if (loading && !audit) return <EmptyHint>加载中…</EmptyHint>;
  if (!audit) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <EmptyHint>暂无拖延诊断报告。需要本工作区的会议承诺。</EmptyHint>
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
      {audit.headline && !headlineAbove && (
        <p style={{ fontFamily: 'var(--serif)', fontSize: 21, lineHeight: 1.38, margin: '0 0 16px', fontWeight: 600 }}>
          {audit.headline}
        </p>
      )}

      <div className="ceo-hero-actions">
        {audit.headline && !headlineAbove && <RoomAgendaAction slug="tower" generatedAt={audit.generatedAt} />}
        {rerunBtn}
      </div>
      <HeroQuestions questions={audit.questions} />

      <section className="ceo-room-details">
        <h3>承诺分布与责任人负载</h3>
        <div className="ceo-findings-grid">
          {/* 左：3 个尖锐问题 + 结构性发现 */}
          <div style={{ minWidth: 0 }}>
            {audit.degraded && <div style={{ fontSize: 12, color: MUTED, marginBottom: 10 }}>本次提问生成降级，仅展示承诺账本规则统计。</div>}
            {audit.findings.map((f, i) => (
              <div key={f.key ?? i} style={{ borderLeft: `3px solid ${f.severity === 'high' ? RED : AMBER}`, padding: '4px 0 4px 12px', marginBottom: 12, ...mutedStyle(Boolean(f.key && findingStates.states.has(f.key))) }}>
                <div style={{ fontSize: 13, lineHeight: 1.58, color: 'rgba(232,239,242,0.9)' }}>{f.text}</div>
                <MeetingEvidence evidence={f.evidence} />
                <FindingActions findingKey={f.key} state={f.key ? findingStates.states.get(f.key) : undefined} onSet={findingStates.set} color="rgba(232,239,242,0.6)" />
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

            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
