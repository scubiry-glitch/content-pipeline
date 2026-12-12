// webapp/src/apps/meeting/topics/TopicBriefCard.tsx
// 单议题 4 段完整脉络卡（ADR-006 P2.3 / P2.5 / PRD-014 M1）
// 结构：背景事实 → 决议与执行承接 → 各方立场（论据/顾虑/待澄清/进展）→ 未决问题与风险；
// 支持下钻三轴、引文回溯原话，以及内联复核钩子（unowned 绑定 / proposed 关系确认）。

import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  axisKnowledgeLink,
  axisPeopleLink,
  axisProjectsLink,
  meetingTranscriptTurnLink,
  personDossierLink,
} from '../../../shared/appLinks';
import type { SummaryMarkFields, TopicBrief } from '../v1Api';
import { AskButton, type AskRespondentRef } from '../ask/askContext';

export interface TranscriptTurnLike {
  index?: number;
  turn?: number;
  speaker?: string;
  text?: string;
  content?: string;
}

interface AnchorOptions {
  node?: string;
  alternative?: boolean;
  followUpId?: string;
}
type SelectedTurn = AnchorOptions & { turn: number; meetingId: string | null };
type TurnPreview = { text: string; speaker?: string; context?: boolean };

export interface TopicBriefCardProps {
  readOnly?: boolean;
  topic: TopicBrief;
  defaultExpanded?: boolean;
  meetingId?: string | null;
  scopeId?: string | null;
  transcriptTurns?: TranscriptTurnLike[];
  sourceExcerpts?: Record<number, string>;
  sourceTurnPreviews?: Record<number, string>;
  alternativeSourceTurns?: Record<number, string>;
  /** P2.5 内联复核回调：打开指定节点的待确认关系浮层 */
  onReviewProposed?: (node: { id: string; title: string; meetingId: string | null }) => void;
  /** P2.5 内联复核回调：打开无主承诺人物绑定浮层 */
  onBindUnowned?: (commitment: { id: string; text: string; rawName: string | null; meetingId: string | null }) => void;
}

const DECISION_STATE_STYLE: Record<string, { label: string; bg: string; fg: string }> = {
  active:        { label: '有效',   bg: 'rgba(16,185,129,0.12)', fg: '#047857' },
  needs_review:  { label: '待复核', bg: 'rgba(245,158,11,0.16)', fg: '#b45309' },
  weak_evidence: { label: '弱证据', bg: 'rgba(234,88,12,0.12)',  fg: '#c2410c' },
  superseded:    { label: '已推翻', bg: 'rgba(100,116,139,0.14)', fg: '#475569' },
};

const STANCE_BADGE: Record<string, { label: string; bg: string; fg: string }> = {
  stated:   { label: '已表态', bg: 'rgba(100,116,139,0.12)', fg: '#475569' },
  support:  { label: '支持', bg: 'rgba(16,185,129,0.12)', fg: '#047857' },
  follow_up: { label: '待办跟进', bg: 'rgba(100,116,139,0.12)', fg: '#475569' },
  alternative: { label: '备选方案', bg: 'rgba(100,116,139,0.12)', fg: '#475569' },
  oppose:   { label: '反对 / 质疑', bg: 'rgba(220,38,38,0.12)',  fg: '#b91c1c' },
  concern:  { label: '顾虑',        bg: 'rgba(234,88,12,0.12)',  fg: '#c2410c' },
  conditional: { label: '有条件同意', bg: 'rgba(245,158,11,0.14)', fg: '#b45309' },
  proposal: { label: '提出方案',    bg: 'rgba(35,104,92,0.10)',  fg: '#1d5b50' },
  mixed:    { label: '双向权衡',    bg: 'rgba(245,158,11,0.14)', fg: '#b45309' },
  reserved: { label: '待澄清',      bg: 'rgba(100,116,139,0.12)', fg: '#475569' },
};

const CMT_STATE_LABEL: Record<string, string> = {
  done: '已兑现',
  on_track: '进行中',
  at_risk: '有风险',
  slipped: '已逾期',
  cancelled: '已取消',
};

/** 预选本会 + 相关的人（模拟） */
function askWith(personId: string | null | undefined, name: string | null | undefined): AskRespondentRef[] {
  const base: AskRespondentRef[] = [{ kind: 'meeting', name: '本会' }];
  return personId ? [...base, { kind: 'person', personId, name: name ?? undefined }] : base;
}

export function TopicBriefCard({
  readOnly = false,
  topic,
  defaultExpanded = false,
  meetingId,
  scopeId,
  transcriptTurns,
  sourceExcerpts,
  sourceTurnPreviews,
  alternativeSourceTurns,
  onReviewProposed,
  onBindUnowned,
}: TopicBriefCardProps) {
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(defaultExpanded);
  // G6.1：议程项卡片隐藏空区块（旧聚类卡保持 4 段 + 空提示）
  const compact = topic.kind === 'agenda' || topic.kind === 'other';
  const [activeTurn, setActiveTurn] = useState<SelectedTurn | null>(null);

  const findTurnText = ({ turn: turnNum, alternative, node, followUpId }: SelectedTurn): TurnPreview | null => {
    if (alternative) {
      const context = meetingId && alternativeSourceTurns?.[turnNum];
      return context ? { text: context } : null;
    }
    if (followUpId) {
      const followUp = topic.openQuestions.find(q => q.id === followUpId)?.followUp;
      const ref = followUp?.meetingId === meetingId && followUp?.evidence.find(e => e.turn === turnNum);
      return ref ? { text: ref.quote } : null;
    }
    if (topic.sourceEvidence !== undefined) {
      const evidence = topic.sourceEvidence.filter(e => e.turn === turnNum && (!node || e.node === node));
      const quotes = [...new Set(evidence.map(e => e.quote))];
      if (quotes.length) return { text: quotes.join('\n') };
      const context = meetingId && sourceTurnPreviews?.[turnNum];
      return context ? { text: context, context: true } : null;
    }
    const sourced = meetingId && sourceExcerpts?.[turnNum];
    if (sourced) return { text: sourced };
    if (!Array.isArray(transcriptTurns) || transcriptTurns.length === 0) return null;
    const hit = transcriptTurns.find((t, i) => (t.turn ?? t.index ?? i + 1) === turnNum);
    if (!hit) return null;
    const text = String(hit.text ?? hit.content ?? '').trim();
    if (!text) return null;
    return { speaker: hit.speaker, text };
  };

  const renderAnchorChips = (anchors: number[], itemMeetingId?: string | null,
    { node, alternative = false, followUpId }: AnchorOptions = {},
  ) => {
    if (!anchors || anchors.length === 0) return null;
    const targetMid = itemMeetingId || meetingId || null;
    return (
      <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap', marginLeft: 6 }}>
        {anchors.slice(0, 4).map((t) => {
          const isSelected = activeTurn?.turn === t && activeTurn.meetingId === targetMid &&
            activeTurn.alternative === alternative && activeTurn.node === node && activeTurn.followUpId === followUpId;
          return (
            <button
              key={t}
              type="button"
              onClick={() => setActiveTurn(isSelected ? null : { turn: t, meetingId: targetMid, alternative, node, followUpId })}
              title={`查看原话锚点 #T${t}`}
              style={{
                border: `1px solid ${isSelected ? 'var(--accent, #23685c)' : 'var(--line, #d6d3cd)'}`,
                background: isSelected ? 'var(--accent-soft, rgba(35,104,92,0.12))' : 'var(--paper, #fff)',
                color: isSelected ? 'var(--accent, #23685c)' : 'var(--ink-3, #64748b)',
                borderRadius: 4,
                padding: '1px 5px',
                fontFamily: 'var(--mono, monospace)',
                fontSize: 10,
                cursor: 'pointer',
              }}
            >
              #T{t}
            </button>
          );
        })}
      </span>
    );
  };

  const activeTurnPreview = activeTurn && activeTurn.meetingId === meetingId ? findTurnText(activeTurn) : null;

  return (
    <article
      data-testid="topic-brief-card"
      style={{
        border: '1px solid var(--line, #e2dfd8)',
        borderRadius: 10,
        background: 'var(--paper, #fff)',
        overflow: 'hidden',
      }}
    >
      {/* 卡片顶栏摘要 */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => setExpanded((e) => !e)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setExpanded((x) => !x); } }}
        style={{
          padding: '16px 20px',
          cursor: 'pointer',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          background: expanded ? 'var(--paper-2, #f8f7f3)' : 'transparent',
          borderBottom: expanded ? '1px solid var(--line-2, #eae7e1)' : 'none',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <h3 style={{
              margin: 0,
              fontFamily: 'var(--serif, Georgia, serif)',
              fontSize: 17,
              fontWeight: 600,
              lineHeight: 1.35,
              color: 'var(--ink, #111827)',
            }}>
              {topic.title}
            </h3>
            {topic.summary && topic.summary !== topic.title && (
              <p style={{ margin: '5px 0 0', fontSize: 13, color: 'var(--ink-2, #475569)', lineHeight: 1.55 }}>
                {topic.summary}
              </p>
            )}
          </div>
          {!readOnly && (
            <AskButton style={{ marginTop: 1 }} focus={{
              kind: '议题', title: topic.title,
              text: [topic.summary, ...topic.decisions.map((d) => `决策：${d.title}`)].filter(Boolean).join('\n'),
              turns: topic.anchors.slice(0, 30),
            }} />
          )}
          <span style={{
            fontFamily: 'var(--mono, monospace)', fontSize: 11, color: 'var(--ink-3, #64748b)',
            padding: '2px 8px', borderRadius: 4, border: '1px solid var(--line-2, #e2e8f0)', flexShrink: 0,
          }}>
            {expanded ? '收起' : '展开脉络'}
          </span>
        </div>

        {/* 状态与主体标签行 */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
          {countBadges(topic).map(([label, n]) => (
            <Badge key={label} bg="var(--paper-3, #f1efe9)" fg="var(--ink-2, #334155)">{label} {n}</Badge>
          ))}
          {topic.hasTension && !topic.tensions?.length && <Badge bg="rgba(220,38,38,0.12)" fg="#b91c1c">存在分歧张力</Badge>}
          {topic.needsReview && <Badge bg="rgba(245,158,11,0.16)" fg="#b45309">需复核</Badge>}
          {topic.hasChronicQuestion && <Badge bg="rgba(180,83,9,0.16)" fg="#92400e">顽疾问题</Badge>}
          {topic.unownedCount > 0 && <Badge bg="rgba(234,88,12,0.14)" fg="#c2410c">无主承诺 {topic.unownedCount}</Badge>}
          {topic.proposedRelationCount > 0 && (
            <Badge bg="rgba(217,119,6,0.16)" fg="#92400e">待确认关系 {topic.proposedRelationCount}</Badge>
          )}
          {topic.tags.map((tag) => (
            <Badge key={tag} bg="rgba(35,104,92,0.09)" fg="#1d5b50">#{tag}</Badge>
          ))}
        </div>
      </div>

      {/* 展开 · 4 段完整脉络 */}
      {expanded && (
        <div style={{ padding: '18px 20px 20px', display: 'flex', flexDirection: 'column', gap: 20 }}>
          {meetingId && topic.anchors?.length > 0 && (
            <div style={{ fontSize: 12 }}>原文依据 {renderAnchorChips(topic.anchors, meetingId)}</div>
          )}
          {/* 引文原话预览条（点击任意 #T 锚点展开） */}
          {activeTurn && (
            <div style={{
              padding: '10px 14px',
              borderRadius: 8,
              border: '1px solid var(--accent, #23685c)',
              background: 'var(--accent-soft, rgba(35,104,92,0.08))',
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: 12,
            }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontFamily: 'var(--mono, monospace)', fontSize: 10.5, color: 'var(--accent, #23685c)', fontWeight: 600 }}>
                  {activeTurn.alternative ? '备选方案所在的原文段落' : (activeTurnPreview?.context || (topic.sourceEvidence && !activeTurnPreview)) ? '发言段落（定位上下文）' : '原话引文锚点'} #T{activeTurn.turn}
                  {activeTurnPreview?.speaker ? ` · ${activeTurnPreview.speaker}` : ''}
                </div>
                <div style={{
                  fontSize: 12.5, color: 'var(--ink, #111827)', marginTop: 4, lineHeight: 1.6,
                  whiteSpace: 'pre-line', maxHeight: 260, overflowY: 'auto',
                }}>
                  {activeTurnPreview?.text ?? '当前视图未内嵌完整转写原文，点击右侧按钮到「核 · 原文」定位该发言段。'}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                {!readOnly && activeTurn.meetingId && (
                  <button
                    type="button"
                    onClick={() => navigate(meetingTranscriptTurnLink(activeTurn.meetingId!, activeTurn.turn))}
                    style={linkBtnStyle}
                  >
                    回到原话 →
                  </button>
                )}
                <button type="button" onClick={() => setActiveTurn(null)} style={ghostBtnStyle}>关闭</button>
              </div>
            </div>
          )}

          {/* ① 背景与可核对事实 */}
          {(!compact || topic.backgroundFacts.length > 0) && <SectionBlock
            num="01"
            title="议题背景与可核对事实"
            actionLabel="知识轴 · 证据层级 →"
            onAction={readOnly ? undefined : () => navigate(axisKnowledgeLink('evidence', scopeId))}
          >
            {topic.backgroundFacts.length === 0 ? (
              <EmptyHint text="暂无已抽取的背景事实或前提假设。" />
            ) : (
              <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 6 }}>
                {topic.backgroundFacts.map((f) => (
                  <li key={f.id} style={{ fontSize: 13, color: 'var(--ink, #111827)', lineHeight: 1.55 }}>
                    {f.grade && <Badge bg="var(--paper-3, #f1f5f9)" fg="var(--ink-2, #334155)" style={{ marginRight: 6 }}>{f.grade} 级</Badge>}
                    {f.state && <Badge bg="var(--paper-3, #f1f5f9)" fg="var(--ink-3, #475569)" style={{ marginRight: 6 }}>{f.state}</Badge>}
                    {f.kind === 'assumption' && compact && <Badge bg="var(--paper-3, #f1f5f9)" fg="var(--ink-3, #475569)" style={{ marginRight: 6 }}>前提</Badge>}
                    {f.speakerName && <strong style={{ marginRight: 4 }}>{f.speakerName}：</strong>}
                    <span>{f.text}</span>
                    {renderAnchorChips(f.anchors, meetingId, { node: (f.kind === 'fact' ? 'claim:' : 'assumption:') + f.id })}
                    <SummaryMark item={f} />
                  </li>
                ))}
              </ul>
            )}
          </SectionBlock>}

          {/* ② 决议与执行承接 */}
          {(!compact || topic.decisions.length > 0) && <SectionBlock
            num="02"
            title="决议与执行承接"
            actionLabel="项目轴 · 决策溯源 →"
            onAction={readOnly ? undefined : () => navigate(axisProjectsLink('provenance', scopeId))}
          >
            {topic.decisions.length === 0 ? (
              <EmptyHint text="该议题尚未形成明确决议。" />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {topic.decisions.map((d) => {
                  const st = DECISION_STATE_STYLE[d.displayState] ?? DECISION_STATE_STYLE.active;
                  return (
                    <div key={d.id} style={{
                      padding: '12px 14px', borderRadius: 8,
                      border: '1px solid var(--line-2, #e5e7eb)', background: 'var(--paper-2, #fafaf9)',
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                        <Badge bg={st.bg} fg={st.fg}>{st.label}</Badge>
                        <strong style={{ fontSize: 13.5, color: 'var(--ink, #111827)' }}>{d.title}</strong>
                        {d.proposerName && (
                          <button
                            type="button"
                            disabled={readOnly || !d.proposerPersonId}
                            onClick={() => !readOnly && d.proposerPersonId && navigate(personDossierLink(d.proposerPersonId, { scopeId, meetingId: d.meetingId }))}
                            style={{
                              border: 0, background: 'transparent', padding: 0,
                              fontSize: 11.5, color: d.proposerPersonId ? 'var(--accent, #23685c)' : 'var(--ink-3, #64748b)',
                              cursor: d.proposerPersonId ? 'pointer' : 'default',
                              textDecoration: d.proposerPersonId ? 'underline' : 'none',
                            }}
                          >
                            提出：{d.proposerName}
                          </button>
                        )}
                        {renderAnchorChips(d.anchors, d.meetingId, { node: 'decision:' + d.id })}
                        <SummaryMark item={d} />
                        {!readOnly && (!d.meetingId || d.meetingId === meetingId) && (
                          <AskButton focus={{ kind: '决策', title: d.title, text: d.rationale ?? undefined, turns: d.anchors }}
                            respondents={askWith(d.proposerPersonId, d.proposerName)} />
                        )}
                        {!readOnly && d.proposedRelationCount > 0 && (
                          <button
                            type="button"
                            onClick={() => onReviewProposed?.({ id: d.id, title: d.title, meetingId: d.meetingId })}
                            style={reviewChipBtnStyle}
                          >
                            {d.proposedRelationCount} 条关系待确认
                          </button>
                        )}
                      </div>
                      {d.rationale && (
                        <div style={{ fontSize: 12.5, color: 'var(--ink-2, #475569)', marginTop: 5, lineHeight: 1.5 }}>
                          理由：{d.rationale}
                        </div>
                      )}
                      {d.commitments.length > 0 && (
                        <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px dashed var(--line-2, #e2e8f0)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {d.commitments.map((c) => (
                            <div key={c.id} style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, fontSize: 12.5 }}>
                              <Badge bg="var(--paper, #fff)" fg="var(--ink-2, #334155)">
                                {CMT_STATE_LABEL[c.state] ?? c.state}
                              </Badge>
                              <span style={{ color: 'var(--ink, #111827)' }}>{c.text}</span>
                              {!readOnly && !c.unowned && (!c.meetingId || c.meetingId === meetingId) && (
                                <AskButton focus={{ kind: '承诺', title: c.text, turns: c.anchors }} respondents={askWith(c.personId, c.ownerName)} />
                              )}
                              {c.unowned && !readOnly ? (
                                <button
                                  type="button"
                                  onClick={() => onBindUnowned?.({ id: c.id, text: c.text, rawName: c.rawName, meetingId: c.meetingId })}
                                  style={unownedChipBtnStyle}
                                >
                                  待绑定人物{c.rawName ? `（原名：${c.rawName}）` : ''}
                                </button>
                              ) : (
                                c.ownerName && (
                                  <button
                                    type="button"
                                    disabled={readOnly || !c.personId}
                                    onClick={() => !readOnly && c.personId && navigate(personDossierLink(c.personId, { scopeId, meetingId: c.meetingId }))}
                                    style={{
                                      border: 0, background: 'transparent', padding: 0,
                                      fontSize: 11.5, color: c.personId ? 'var(--accent, #23685c)' : 'var(--ink-3, #64748b)',
                                      cursor: c.personId ? 'pointer' : 'default',
                                    }}
                                  >
                                    @{c.ownerName}
                                  </button>
                                )
                              )}
                              {c.overdueDays != null && c.overdueDays > 0 && (
                                <Badge bg="rgba(220,38,38,0.12)" fg="#b91c1c">逾期 {c.overdueDays} 天</Badge>
                              )}
                              {!readOnly && c.proposedRelationCount > 0 && (
                                <button
                                  type="button"
                                  onClick={() => onReviewProposed?.({ id: c.id, title: c.text, meetingId: c.meetingId })}
                                  style={reviewChipBtnStyle}
                                >
                                  {c.proposedRelationCount} 条待确认
                                </button>
                              )}
                              {renderAnchorChips(c.anchors, c.meetingId, { node: 'commitment:' + c.id })}
                              <SummaryMark item={c} />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </SectionBlock>}

          {/* ③ 各方立场 */}
          {(!compact || topic.stances.length > 0 || (topic.unattributed?.length ?? 0) > 0) && <SectionBlock
            num="03"
            title="各方立场与跟进"
            actionLabel="人物轴 · 承诺与画像 →"
            onAction={readOnly ? undefined : () => navigate(axisPeopleLink('commitments', scopeId))}
          >
            {topic.stances.length === 0 ? (
              <EmptyHint text="暂无已归属的立场或跟进记录。" />
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
                {topic.stances.map((s) => {
                  const concerns = s.concerns.filter(c => c.kind !== 'counterfactual');
                  const legacyAlternatives = s.concerns.filter(c => c.kind === 'counterfactual');
                  const alternatives = s.rejectedAlternatives ?? legacyAlternatives;
                  let stance = s.stance;
                  if (!s.statements?.length && (legacyAlternatives.length || ((stance === 'support' || stance === 'mixed') && s.progress.length && !s.claims.length))) {
                    if (s.claims.length) stance = concerns.length ? 'mixed' : 'support';
                    else if (concerns.length) stance = 'oppose';
                    else if (s.positions?.length) stance = 'stated';
                    else stance = s.progress.length ? 'follow_up' : 'alternative';
                  }
                  const sb = STANCE_BADGE[stance] ?? STANCE_BADGE.reserved;
                  return (
                    <div key={`${s.personId ?? 'anon'}-${s.name}`} style={{
                      padding: '12px 14px', borderRadius: 8,
                      border: '1px solid var(--line-2, #e5e7eb)', background: 'var(--paper-2, #fafaf9)',
                      display: 'flex', flexDirection: 'column', gap: 6,
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <button
                          type="button"
                          disabled={readOnly || !s.personId}
                          onClick={() => s.personId && navigate(personDossierLink(s.personId, { scopeId, meetingId }))}
                          style={{
                            border: 0, background: 'transparent', padding: 0, textAlign: 'left',
                            fontWeight: 600, fontSize: 13.5,
                            color: s.personId ? 'var(--accent, #23685c)' : 'var(--ink, #111827)',
                            cursor: s.personId ? 'pointer' : 'default',
                          }}
                        >
                          {s.name}{s.personId ? ' ↗' : ''}
                        </button>
                        <Badge bg={sb.bg} fg={sb.fg}>{sb.label}</Badge>
                      </div>
                      {s.statements?.map((st) => (
                        <div key={st.id} style={{ fontSize: 12.5, color: 'var(--ink, #111827)', lineHeight: 1.5 }}>
                          <strong style={{ color: (STANCE_BADGE[st.stance] ?? STANCE_BADGE.reserved).fg }}>
                            {(STANCE_BADGE[st.stance] ?? STANCE_BADGE.reserved).label}{st.reported ? '（转述）' : ''}
                          </strong>
                          　{st.text}
                          {renderAnchorChips(st.anchors, meetingId, { node: 'stance:' + st.id })}
                        </div>
                      ))}
                      {s.claims.length > 0 && (
                        <div style={{ fontSize: 12, color: 'var(--ink-2, #334155)' }}>
                          <strong style={{ color: 'var(--ink, #111827)' }}>论据：</strong>
                          {s.claims.map((c) => c.text).join('；')}
                        </div>
                      )}
                      {concerns.length > 0 && (
                        <div style={{ fontSize: 12, color: '#991b1b' }}>
                          <strong>顾虑：</strong>
                          {concerns.map((c) => c.text).join('；')}
                        </div>
                      )}
                      {alternatives.map(option => (
                        <div key={option.id} style={{ fontSize: 12, color: 'var(--ink-2, #334155)' }}>
                          <strong>未采用的备选方案</strong>　{option.text}
                          {meetingId && renderAnchorChips(option.anchors, meetingId, { alternative: true, node: 'counterfactual:' + option.id })}
                        </div>
                      ))}
                      {s.positions?.map((p) => (
                        <div key={p.id + ':' + p.text} style={{ fontSize: 12, color: 'var(--ink-2, #334155)' }}>
                          <strong>{p.reported ? '转述' : '立场引文'}</strong>　{p.text}
                        </div>
                      ))}
                      {s.openQuestions.length > 0 && (
                        <div style={{ fontSize: 12, color: '#92400e' }}>
                          <strong>待澄清：</strong>
                          {s.openQuestions.map((q) => q.text).join('；')}
                        </div>
                      )}
                      {s.progress.length > 0 && (
                        <div style={{ fontSize: 12, color: 'var(--ink-3, #475569)' }}>
                          <strong>推进：</strong>
                          {s.progress.map((p) => `${p.text} (${CMT_STATE_LABEL[p.state] ?? p.state})${p.fromSummary ? '〔纪要补充〕' : ''}`).join('；')}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {(topic.unattributed?.length ?? 0) > 0 && (
              <ul style={{ margin: '10px 0 0', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {topic.unattributed!.map((x) => (
                  <li key={x.id} style={{ fontSize: 12.5, color: 'var(--ink-2, #334155)' }}>
                    <strong>{x.kind === 'judgment' ? '判断' : '未采用的方案'}</strong>　{x.text}
                    {renderAnchorChips(x.anchors, meetingId, x.kind === 'counterfactual' ? { alternative: true, node: 'counterfactual:' + x.id } : { node: 'judgment:' + x.id })}
                  </li>
                ))}
              </ul>
            )}
          </SectionBlock>}

          {/* ④ 分歧张力（G6.1 独立成块） */}
          {(topic.tensions?.length ?? 0) > 0 && (
            <SectionBlock num="04" title="分歧张力" actionLabel="张力轴 →">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {topic.tensions!.map((t) => (
                  <div key={t.id} style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid rgba(220,38,38,0.25)', background: 'rgba(220,38,38,0.04)' }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink, #111827)' }}>
                      {t.topic}
                      {t.parties.length > 0 && <span style={{ fontWeight: 400, color: 'var(--ink-3, #64748b)', marginLeft: 8, fontSize: 12 }}>{t.parties.join(' ↔ ')}</span>}
                    </div>
                    {t.summary && <div style={{ fontSize: 12.5, color: 'var(--ink-2, #334155)', marginTop: 3 }}>{t.summary}</div>}
                    {renderAnchorChips(t.anchors, meetingId, { node: 'tension:' + t.id })}
                  </div>
                ))}
              </div>
            </SectionBlock>
          )}

          {/* ⑤ 未决问题与风险阻塞 */}
          {(!compact || topic.openQuestions.length > 0 || topic.risks.length > 0) && <SectionBlock
            num="05"
            title="未决问题与风险阻塞"
            actionLabel="项目轴 · 未解问题 →"
            onAction={readOnly ? undefined : () => navigate(axisProjectsLink('questions', scopeId))}
          >
            {topic.openQuestions.length === 0 && topic.risks.length === 0 ? (
              <EmptyHint text="该议题暂无未决问题或高热风险。" />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {topic.openQuestions.map((q) => (
                  <div key={q.id} style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, fontSize: 13 }}>
                    <Badge bg={q.chronic ? 'rgba(180,83,9,0.16)' : 'var(--paper-3, #f1f5f9)'} fg={q.chronic ? '#92400e' : 'var(--ink-2, #334155)'}>
                      {q.chronic ? `顽疾 ×${q.timesRaised}` : `问题 ×${q.timesRaised}`}
                    </Badge>
                    <span style={{ color: 'var(--ink, #111827)' }}>{q.text}</span>
                    {q.ownerName && <span style={{ fontSize: 11.5, color: 'var(--ink-3, #64748b)' }}>负责：{q.ownerName}</span>}
                    {!readOnly && q.proposedRelationCount > 0 && (
                      <button
                        type="button"
                        onClick={() => onReviewProposed?.({ id: q.id, title: q.text, meetingId: q.lastRaisedMeetingId ?? q.meetingId })}
                        style={reviewChipBtnStyle}
                      >
                        {q.proposedRelationCount} 条待确认
                      </button>
                    )}
                    {meetingId && q.meetingId && q.meetingId !== meetingId && q.anchors.length > 0 && (
                      <span>来源会议</span>
                    )}
                    {renderAnchorChips(q.anchors, q.meetingId, { node: 'question:' + q.id })}
                    <SummaryMark item={q} />
                    {meetingId && q.followUp?.meetingId === meetingId && q.followUp.evidence.length > 0 && (
                      <span aria-label="本场续议依据">
                        本场续议
                        {renderAnchorChips(q.followUp.evidence.map(e => e.turn), meetingId, {
                          followUpId: q.id,
                        })}
                      </span>
                    )}
                  </div>
                ))}
                {topic.risks.map((r) => (
                  <div key={r.id} style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, fontSize: 13 }}>
                    <Badge bg="rgba(220,38,38,0.12)" fg="#b91c1c">
                      风险{r.severity ? ` · ${r.severity}` : ''}
                    </Badge>
                    <span style={{ color: 'var(--ink, #111827)' }}>{r.text}</span>
                    {r.heat != null && <span style={{ fontFamily: 'var(--mono, monospace)', fontSize: 11, color: '#b91c1c' }}>热度 {r.heat.toFixed(2)}</span>}
                    {renderAnchorChips(r.anchors, meetingId, { node: 'risk:' + r.id })}
                    <SummaryMark item={r} />
                  </div>
                ))}
              </div>
            )}
          </SectionBlock>}
        </div>
      )}
    </article>
  );
}

/** 卡片头部计数：只显示非零项（G6.1）；旧聚类卡保持决议 / 立场 / 未决三项 */
function countBadges(topic: TopicBrief): Array<[string, number]> {
  const stancePeople = topic.stances.filter(s => s.statements?.length || s.claims.length || s.concerns.some(c => c.kind !== 'counterfactual') || s.positions?.length).length;
  if (!topic.kind || topic.kind === 'cluster') {
    return [['决议', topic.decisions.length], ['立场', stancePeople], ['未决', topic.openQuestions.length]];
  }
  const commitments = new Set([...topic.decisions.flatMap(d => d.commitments.map(c => c.id)), ...topic.stances.flatMap(s => s.progress.map(p => p.id))]).size;
  const rows: Array<[string, number]> = [
    ['决议', topic.decisions.length], ['立场', stancePeople], ['张力', topic.tensions?.length ?? 0],
    ['未决', topic.openQuestions.length], ['风险', topic.risks.length], ['承诺', commitments], ['背景', topic.backgroundFacts.length],
  ];
  return rows.filter(([, n]) => n > 0);
}

/** G6.2：纪要补充 / 纪要说法不同的标记 */
export function SummaryMark({ item }: { item: SummaryMarkFields }) {
  if (!item.fromSummary && !item.summaryConflict) return null;
  return (
    <>
      {item.fromSummary && (
        <span title="会后纪要里有、逐字稿里没有对应发言" style={{ marginLeft: 6 }}>
          <Badge bg="rgba(37,99,235,0.10)" fg="#1d4ed8">纪要补充</Badge>
        </span>
      )}
      {item.summaryConflict && (
        <span
          title={item.summaryConflict.quote ? `纪要原文：${item.summaryConflict.quote}` : undefined}
          style={{ display: 'block', marginTop: 2, fontSize: 12, color: '#b45309' }}
        >
          纪要说法不同：{item.summaryConflict.note}
        </span>
      )}
    </>
  );
}

function SectionBlock({
  num,
  title,
  actionLabel,
  onAction,
  children,
}: {
  num: string;
  title: string;
  actionLabel: string;
  onAction?: () => void;
  children: React.ReactNode;
}) {
  return (
    <section>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontFamily: 'var(--mono, monospace)', fontSize: 10.5, color: 'var(--ink-4, #94a3b8)' }}>{num}</span>
          <h4 style={{ margin: 0, fontSize: 13.5, fontWeight: 600, color: 'var(--ink, #111827)' }}>{title}</h4>
        </div>
        {onAction && <button type="button" onClick={onAction} style={ghostBtnStyle}>{actionLabel}</button>}
      </div>
      {children}
    </section>
  );
}

function Badge({ bg, fg, children, style }: { bg: string; fg: string; children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', padding: '2px 7px', borderRadius: 4,
      background: bg, color: fg, fontSize: 11, fontFamily: 'var(--mono, monospace)', fontWeight: 500,
      ...style,
    }}>
      {children}
    </span>
  );
}

function EmptyHint({ text }: { text: string }) {
  return <div style={{ fontSize: 12.5, color: 'var(--ink-3, #64748b)', fontStyle: 'italic' }}>{text}</div>;
}

const linkBtnStyle: React.CSSProperties = {
  border: '1px solid var(--accent, #23685c)',
  background: 'var(--accent, #23685c)',
  color: '#fff',
  borderRadius: 5,
  padding: '4px 10px',
  fontSize: 11.5,
  cursor: 'pointer',
};

const ghostBtnStyle: React.CSSProperties = {
  border: '1px solid var(--line-2, #e2e8f0)',
  background: 'transparent',
  color: 'var(--ink-2, #475569)',
  borderRadius: 5,
  padding: '3px 8px',
  fontSize: 11,
  cursor: 'pointer',
};

const reviewChipBtnStyle: React.CSSProperties = {
  border: '1px solid rgba(217,119,6,0.45)',
  background: 'rgba(217,119,6,0.12)',
  color: '#92400e',
  borderRadius: 999,
  padding: '2px 8px',
  fontSize: 11,
  fontWeight: 600,
  cursor: 'pointer',
};

const unownedChipBtnStyle: React.CSSProperties = {
  border: '1px solid rgba(234,88,12,0.45)',
  background: 'rgba(234,88,12,0.12)',
  color: '#c2410c',
  borderRadius: 999,
  padding: '2px 8px',
  fontSize: 11,
  fontWeight: 600,
  cursor: 'pointer',
};
