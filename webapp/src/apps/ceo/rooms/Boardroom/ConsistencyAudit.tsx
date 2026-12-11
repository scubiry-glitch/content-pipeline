import { EnqueueRunButton } from '../../shared/EnqueueRunButton';
// Boardroom · 口径一致性审查（CEO 房间标志 AI 功能 P5-5）
// 对照上次董事会简报 / 决策沿革 / 董事反复关切 / 逾期承诺 / 知识库汇报材料（P6.10），指出前后对不上的口径与最可能被追问的一句。
// 工作区没有登记董事时，「董事」显示为「汇报对象」（audienceMode = report_audience）。
// 数据：GET /api/v1/ceo/boardroom/consistency

import { useCallback, useEffect, useState } from 'react';
import { RoomAgendaAction, HeroQuestions, MeetingEvidence, DocumentEvidence } from '../_shared/RoomHeroShared';
import { EmptyHint } from '../_shared/DataState';
import { FindingActions, mutedStyle, useFindingStates } from '../_shared/FindingActions';

interface Evidence { meetingId?: string; assetId?: string; title: string; date: string; note?: string }
interface Finding { kind: string; severity: 'high' | 'medium' | 'low'; text: string; evidence: Evidence[]; key?: string }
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
    saidDocs?: number;
    progressDocs?: number;
  };
  generatedAt: string;
  degraded: boolean;
  audienceMode?: 'directors' | 'report_audience';
}

const INK = '#F0E8D6';
const GOLD = '#D4A84B';
const RED = '#C46A50';
const MUTED = 'rgba(240,232,214,0.6)';

export function ConsistencyAudit() {
  const [audit, setAudit] = useState<Audit | null>(null);
  const findingStates = useFindingStates('boardroom');
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    fetch('/api/v1/ceo/boardroom/consistency')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setAudit(d?.audit ?? null))
      .catch(() => setAudit(null))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const rerunBtn = <EnqueueRunButton axis="boardroom-consistency" endpoint="/api/v1/ceo/boardroom/consistency/run" scopeKind="library" metadata={{ force: true }} label="重新审查" productName="口径一致性审查" onCompleted={load} />;

  if (loading && !audit) return <EmptyHint>加载中…</EmptyHint>;
  if (!audit) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <EmptyHint>暂无口径一致性审查报告。需要本工作区的简报、决策、董事关切，或知识库里的汇报材料（提纲、汇报、督办清单等）。</EmptyHint>
        {rerunBtn}
      </div>
    );
  }

  const reportAudience = audit.audienceMode === 'report_audience';
  const audience = reportAudience ? '汇报对象' : '董事';
  const saidDocs = audit.totals.saidDocs ?? 0;
  const progressDocs = audit.totals.progressDocs ?? 0;
  const { cards, others } = pairMismatches(audit.mismatches, audit.findings);

  return (
    <div style={{ color: INK }}>
      {audit.headline && (
        <p style={{ fontFamily: 'var(--serif)', fontSize: 21, lineHeight: 1.38, margin: '0 0 16px', fontWeight: 600, color: '#FFF7E4' }}>
          {audit.headline}
        </p>
      )}

      <div className="ceo-hero-actions">
        {audit.headline && <RoomAgendaAction slug="boardroom" generatedAt={audit.generatedAt} />}
        {rerunBtn}
      </div>
      <HeroQuestions questions={audit.questions} />

      <section className="ceo-room-details">
        <h3>{audience}追问与口径对照</h3>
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

        <div style={{ fontSize: 12, color: MUTED, marginBottom: 10 }}>
          口径错位对照 · {audit.totals.latestSession ?? (saidDocs > 0 ? `汇报材料 ${saidDocs} 份` : '最新简报')}
          {reportAudience ? ` · 进展材料 ${progressDocs} 份` : ` · 高频未结关切 ${audit.totals.repeatedConcerns} 项`}
        </div>

        {/* 口径错位：一处一张卡，并排铺满；同一话题的 said_vs_reality_gap 发现（带证据）并入卡片，不再左右各列一遍 */}
        {cards.length > 0 && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 14, marginBottom: 16 }}>
            {cards.map(({ mismatch: m, finding: f }, i) => (
              <div key={f?.key ?? i} style={{ minWidth: 0, padding: '12px 14px', background: 'rgba(212,168,75,0.06)', border: '1px solid rgba(212,168,75,0.24)', borderTop: `3px solid ${f?.severity === 'medium' ? GOLD : RED}`, borderRadius: 4, ...mutedStyle(Boolean(f?.key && findingStates.states.has(f.key))) }}>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: GOLD, marginBottom: 6 }}>{m.topic}</div>
                <div style={{ fontSize: 12.5, lineHeight: 1.55, color: 'rgba(240,232,214,0.78)', marginBottom: 5 }}>
                  <span style={{ color: MUTED }}>之前说：</span>{m.saidBefore}
                </div>
                <div style={{ fontSize: 12.5, lineHeight: 1.55, color: '#FFB89A' }}>
                  <span style={{ color: RED }}>现在：</span>{m.realityNow}
                </div>
                {f && (
                  <>
                    <MeetingEvidence evidence={f.evidence} />
                    <DocumentEvidence evidence={f.evidence} />
                    <FindingActions findingKey={f.key} state={f.key ? findingStates.states.get(f.key) : undefined} onSet={findingStates.set} color="rgba(240,232,214,0.6)" />
                  </>
                )}
              </div>
            ))}
          </div>
        )}

        {/* 其余确定性发现（逾期承诺、反复关切等）：一条占满，多条自动分栏 */}
        {others.length > 0 && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '4px 20px' }}>
            {others.map((f, i) => (
              <div key={f.key ?? i} style={{ minWidth: 0, borderLeft: `3px solid ${f.severity === 'high' ? RED : GOLD}`, padding: '4px 0 4px 12px', marginBottom: 11, ...mutedStyle(Boolean(f.key && findingStates.states.has(f.key))) }}>
                <div style={{ fontSize: 13, lineHeight: 1.55, color: 'rgba(240,232,214,0.9)' }}>{f.text}</div>
                <MeetingEvidence evidence={f.evidence} />
                <DocumentEvidence evidence={f.evidence} />
                <FindingActions findingKey={f.key} state={f.key ? findingStates.states.get(f.key) : undefined} onSet={findingStates.set} color="rgba(240,232,214,0.6)" />
              </div>
            ))}
          </div>
        )}

        <div style={{ fontSize: 11, color: MUTED, marginTop: 6 }}>
          {new Date(audit.generatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 审查
        </div>
      </section>
    </div>
  );
}

/** 把同话题的 said_vs_reality_gap 发现（文本以「话题」开头）并到对应错位卡上；没配上的发现留在下方列表 */
function pairMismatches(mismatches: Mismatch[], findings: Finding[]): { cards: Array<{ mismatch: Mismatch; finding?: Finding }>; others: Finding[] } {
  const used = new Set<Finding>();
  const cards = mismatches.map((mismatch) => {
    const finding = findings.find((f) => !used.has(f) && f.kind === 'said_vs_reality_gap' && f.text.startsWith(`「${mismatch.topic}」`));
    if (finding) used.add(finding);
    return { mismatch, finding };
  });
  return { cards, others: findings.filter((f) => !used.has(f)) };
}
