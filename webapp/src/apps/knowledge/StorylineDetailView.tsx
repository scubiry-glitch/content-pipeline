// webapp/src/apps/knowledge/StorylineDetailView.tsx
// 纯渲染层：故事线详情 8 视图（概览/时间线/因果图/节点管理/5W2H/共识分歧/事实核查/相关文档）
import React, { useState } from 'react';
import { DIAGNOSTIC_BY_KEY } from './graphModel';
import { formatPivotCellLabel } from './pivotModel';
import type { Detail as RichStorylineDetail } from './storiesApi';
import {
  STORYLINE_DETAIL_TABS,
  sortStorylineMembersByTime,
  type StorylineCausalEdge,
  type StorylineConsensusItem,
  type StorylineDetailData,
  type StorylineDetailTabKey,
  type StorylineGoalView,
} from './storylinesModel';

export interface StorylineDetailViewProps {
  detail: StorylineDetailData;
  activeTab: StorylineDetailTabKey;
  onSelectTab: (tab: StorylineDetailTabKey) => void;
  goal: StorylineGoalView | null;
  causalityEdges: StorylineCausalEdge[];
  consensusItems: StorylineConsensusItem[];
  onSaveGoal: (goalText: string, confirmed: boolean) => void;
  savingGoal?: boolean;
  onOpenNode?: (kind: string, id: string) => void;
  onOpenStoryline?: (lineKey: string) => void;
  richDetail?: RichStorylineDetail | null;
  summarySlot?: React.ReactNode;
  memberAdderSlot?: React.ReactNode;
  onRemoveMember?: (kind: 'document' | 'discussion' | 'meeting_question', id: string) => void;
  removingMemberKey?: string | null;
}

const cardStyle: React.CSSProperties = {
  border: '1px solid var(--kb-line, #e5e7eb)',
  borderRadius: 10,
  padding: 16,
  background: 'var(--kb-surface, #ffffff)',
};

export function StorylineDetailView({
  detail,
  activeTab,
  onSelectTab,
  goal,
  causalityEdges,
  consensusItems,
  onSaveGoal,
  savingGoal = false,
  onOpenNode,
  onOpenStoryline,
  richDetail,
  summarySlot,
  memberAdderSlot,
  onRemoveMember,
  removingMemberKey,
}: StorylineDetailViewProps) {
  const [goalDraft, setGoalDraft] = useState(goal?.goal ?? richDetail?.goal?.text ?? '');
  const orderedMembers = sortStorylineMembersByTime(detail.members);
  const docMembers = orderedMembers.filter((m) => m.kind === 'document');
  const titleById = new Map(detail.members.map((m) => [m.id, m.title || m.id]));
  const richAnalysis = richDetail?.analysis ?? [];
  const fiveW2HFromRich = richAnalysis.filter((a) => Object.keys(a.fiveW2H ?? {}).length > 0);
  const consensusFromRich = richAnalysis.filter(
    (a) => (a.consensus?.length ?? 0) > 0 || (a.divergence?.length ?? 0) > 0 || (a.tensions?.length ?? 0) > 0,
  );
  const claimsFromRich = richAnalysis.filter((a) => (a.claims?.length ?? 0) > 0);
  const fiveW2HList = detail.members.map((m) => m.enrichment?.fiveW2H).filter(Boolean) as Record<string, unknown>[];
  const factCheckList = detail.members.map((m) => m.enrichment?.factCheck).filter(Boolean) as Record<string, unknown>[];

  return (
    <div>
      {/* 8 视图页签栏 */}
      <div
        role="tablist"
        aria-label="故事线详情视图"
        style={{ display: 'flex', gap: 6, flexWrap: 'wrap', borderBottom: '1px solid var(--kb-line, #e5e7eb)', paddingBottom: 10, marginBottom: 14 }}
      >
        {STORYLINE_DETAIL_TABS.map((t) => {
          const active = activeTab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onSelectTab(t.key)}
              style={{
                padding: '6px 12px',
                borderRadius: 6,
                fontSize: 13,
                cursor: 'pointer',
                border: active ? '1px solid var(--kb-accent, #2563eb)' : '1px solid var(--kb-line, #e5e7eb)',
                background: active ? 'var(--kb-accent-soft, #eff6ff)' : 'var(--kb-surface, #fff)',
                color: active ? 'var(--kb-accent, #1d4ed8)' : 'var(--kb-ink-2, #374151)',
                fontWeight: active ? 600 : 400,
              }}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {/* 1. 概览 + 目标人工确认 */}
      {activeTab === 'overview' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <section style={cardStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
              <h2 style={{ fontSize: 16, margin: 0 }}>故事线目标（人工确认防覆盖）</h2>
              {goal?.confirmed || richDetail?.goal?.confirmed ? (
                <span style={{ fontSize: 12, padding: '2px 8px', borderRadius: 999, background: 'var(--kb-sage-soft, #ecfdf5)', color: 'var(--kb-sage, #047857)', border: '1px solid var(--kb-sage-soft, #a7f3d0)', fontWeight: 600 }}>
                  人工已确认 · 重跑不覆盖
                </span>
              ) : (
                <span style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>尚未人工确认</span>
              )}
            </div>
            {(goal?.goal || richDetail?.goal?.text) && (
              <p style={{ margin: '0 0 10px', fontSize: 14, color: 'var(--kb-ink, #111827)', background: 'var(--kb-surface-2, #f9fafb)', padding: '10px 12px', borderRadius: 6 }}>
                {goal?.goal || richDetail?.goal?.text}
              </p>
            )}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                type="text"
                aria-label="编辑故事线目标"
                placeholder="输入并确认本故事线的清晰目标…"
                value={goalDraft}
                onChange={(e) => setGoalDraft(e.target.value)}
                style={{ flex: 1, minWidth: 260, padding: '7px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', fontSize: 13 }}
              />
              <button
                type="button"
                disabled={savingGoal || !goalDraft.trim()}
                onClick={() => onSaveGoal(goalDraft.trim(), true)}
                style={{ padding: '7px 14px', borderRadius: 6, border: 'none', background: 'var(--kb-accent, #2563eb)', color: 'var(--kb-on-accent, #fff)', fontWeight: 600, cursor: 'pointer', fontSize: 13 }}
              >
                {savingGoal ? '保存中…' : '确认目标'}
              </button>
            </div>
          </section>

          <section style={cardStyle}>
            <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>诊断与信号指标</h2>
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
              <span>证据数：<strong>{detail.memberCount}</strong></span>
              <span>高信号：<strong>{detail.signal.high}</strong></span>
              <span>综合分：<strong>{detail.signal.score5.toFixed(2)}</strong>（{formatPivotCellLabel('signalTier', detail.signal.tier)}）</span>
              <span>内容达标：<strong>{detail.content.qualified ? '达标' : `未达标（${detail.content.reasons.join('、') || '证据不足'}）`}</strong></span>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
              {detail.flags.map((f) => (
                <span key={f} style={{ fontSize: 12, padding: '2px 8px', borderRadius: 999, background: 'var(--kb-surface-2, #f3f4f6)', color: 'var(--kb-ink-2, #374151)' }}>
                  {DIAGNOSTIC_BY_KEY[f]?.label ?? f}
                </span>
              ))}
            </div>
          </section>

          {summarySlot}
        </div>
      )}

      {/* 2. 时间线 */}
      {activeTab === 'timeline' && (
        <section style={cardStyle}>
          <h2 style={{ fontSize: 15, margin: '0 0 12px' }}>按时间演进（{orderedMembers.length} 条）</h2>
          {orderedMembers.length === 0 ? (
            <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>暂无成员时间记录。</div>
          ) : (
            <ol style={{ margin: 0, paddingLeft: 20, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {orderedMembers.map((m) => (
                <li key={`${m.kind}:${m.id}`} style={{ fontSize: 13 }}>
                  <span style={{ color: 'var(--kb-ink-3, #6b7280)', marginRight: 8 }}>{m.at ? m.at.slice(0, 10) : '无日期'}</span>
                  <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: 4, background: 'var(--kb-accent-soft, #eff6ff)', color: 'var(--kb-accent, #1d4ed8)', marginRight: 8 }}>
                    {formatPivotCellLabel('nodeType', m.kind)}
                  </span>
                  {onOpenNode ? (
                    <button
                      type="button"
                      onClick={() => onOpenNode(m.kind, m.id)}
                      style={{ background: 'none', border: 'none', padding: 0, color: 'var(--kb-accent, #1d4ed8)', cursor: 'pointer', fontWeight: 500 }}
                    >
                      {m.title || m.id}
                    </button>
                  ) : (
                    <span>{m.title || m.id}</span>
                  )}
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      {/* 3. 因果图 */}
      {activeTab === 'causality' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <section style={cardStyle}>
            <h2 style={{ fontSize: 15, margin: '0 0 12px' }}>
              线内因果边（{causalityEdges.length || richDetail?.causality?.edges?.length || 0} 条）
            </h2>
            {causalityEdges.length > 0 ? (
              <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
                {causalityEdges.map((e, i) => (
                  <li key={`${e.from}-${e.to}-${i}`}>
                    <span>{titleById.get(e.from) ?? e.from}</span> → <span>{titleById.get(e.to) ?? e.to}</span>
                    {e.relation && <span style={{ marginLeft: 8, color: 'var(--kb-ink-2, #4b5563)' }}>({e.relation})</span>}
                    {typeof e.gapDays === 'number' && <span style={{ marginLeft: 8, color: 'var(--kb-ink-3, #6b7280)' }}>间隔 {e.gapDays} 天</span>}
                  </li>
                ))}
              </ul>
            ) : (richDetail?.causality?.edges?.length ?? 0) > 0 ? (
              <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
                {richDetail!.causality.edges.map((e, i) => (
                  <li key={`${e.from}-${e.to}-${i}`}>
                    <span>{titleById.get(e.from) ?? e.from}</span> → <span>{titleById.get(e.to) ?? e.to}</span>
                    <span style={{ marginLeft: 8, color: 'var(--kb-ink-3, #6b7280)' }}>时序推断 · 间隔 {e.lagDays} 天</span>
                  </li>
                ))}
              </ul>
            ) : (
              <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>当前故事线暂无可计算的时序因果边。</div>
            )}
          </section>

          {((richDetail?.handoffs?.length ?? 0) > 0 || (richDetail?.relatedLines?.length ?? 0) > 0) && (
            <section style={cardStyle}>
              <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>跨线关联与时序交接</h2>
              {(richDetail?.handoffs ?? []).length > 0 && (
                <ul style={{ margin: '0 0 10px', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
                  {richDetail!.handoffs.map((h, i) => (
                    <li key={i}>
                      <button
                        type="button"
                        onClick={() => onOpenStoryline?.(h.from)}
                        style={{ background: 'none', border: 'none', padding: 0, color: 'var(--kb-accent, #1d4ed8)', cursor: 'pointer' }}
                      >
                        {h.fromLabel}
                      </button>
                      {' → '}
                      <button
                        type="button"
                        onClick={() => onOpenStoryline?.(h.to)}
                        style={{ background: 'none', border: 'none', padding: 0, color: 'var(--kb-accent, #1d4ed8)', cursor: 'pointer' }}
                      >
                        {h.toLabel}
                      </button>
                      <span style={{ marginLeft: 8, color: 'var(--kb-ink-3, #6b7280)' }}>时序交接候选 · 间隔 {h.gapDays} 天</span>
                    </li>
                  ))}
                </ul>
              )}
              {(richDetail?.relatedLines ?? []).length > 0 && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {richDetail!.relatedLines.map((l) => (
                    <button
                      key={l.key}
                      type="button"
                      onClick={() => onOpenStoryline?.(l.key)}
                      style={{
                        fontSize: 12,
                        padding: '4px 10px',
                        border: '1px solid var(--kb-line, #d1d5db)',
                        background: 'var(--kb-surface-2, #f9fafb)',
                        color: 'var(--kb-accent, #1d4ed8)',
                        cursor: 'pointer',
                      }}
                    >
                      {l.label} · 共有 {l.shared} 来源
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* 4. 节点管理 */}
      {activeTab === 'members' && (
        <section style={cardStyle}>
          <h2 style={{ fontSize: 15, margin: '0 0 12px' }}>全部成员节点（{detail.members.length}）</h2>
          {memberAdderSlot}
          {detail.members.length === 0 ? (
            <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>暂无成员节点。</div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--kb-line, #e5e7eb)', color: 'var(--kb-ink-3, #6b7280)' }}>
                  <th style={{ padding: '6px 8px' }}>类型</th>
                  <th style={{ padding: '6px 8px' }}>标题 / ID</th>
                  <th style={{ padding: '6px 8px' }}>日期</th>
                  <th style={{ padding: '6px 8px' }}>出处数</th>
                  {onRemoveMember && <th style={{ padding: '6px 8px', textAlign: 'right' }}>操作</th>}
                </tr>
              </thead>
              <tbody>
                {detail.members.map((m) => {
                  const rowKey = `${m.kind}:${m.id}`;
                  return (
                    <tr key={rowKey} style={{ borderBottom: '1px solid var(--kb-line-soft, #f3f4f6)' }}>
                      <td style={{ padding: '6px 8px' }}>{formatPivotCellLabel('nodeType', m.kind)}</td>
                      <td style={{ padding: '6px 8px' }}>
                        {onOpenNode ? (
                          <button
                            type="button"
                            onClick={() => onOpenNode(m.kind, m.id)}
                            style={{ background: 'none', border: 'none', padding: 0, color: 'var(--kb-accent, #1d4ed8)', cursor: 'pointer', textAlign: 'left' }}
                          >
                            {m.title || m.id}
                          </button>
                        ) : (
                          m.title || m.id
                        )}
                      </td>
                      <td style={{ padding: '6px 8px', color: 'var(--kb-ink-3, #6b7280)' }}>{m.at ? m.at.slice(0, 10) : '—'}</td>
                      <td style={{ padding: '6px 8px', color: 'var(--kb-ink-3, #6b7280)' }}>{m.origins?.length ?? 0}</td>
                      {onRemoveMember && (
                        <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                          <button
                            type="button"
                            disabled={removingMemberKey === rowKey}
                            onClick={() => onRemoveMember(m.kind, m.id)}
                            style={{
                              fontSize: 12,
                              padding: '3px 8px',
                              border: '1px solid var(--kb-rose, #dc2626)',
                              background: 'var(--kb-rose-soft, #fef2f2)',
                              color: 'var(--kb-rose, #b91c1c)',
                              cursor: 'pointer',
                            }}
                          >
                            {removingMemberKey === rowKey ? '移出中…' : '移出本线'}
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      )}

      {/* 5. 5W2H */}
      {activeTab === 'fiveW2H' && (
        <section style={cardStyle}>
          <h2 style={{ fontSize: 15, margin: '0 0 12px' }}>5W2H 结构化要素</h2>
          {fiveW2HFromRich.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {fiveW2HFromRich.map((a) => (
                <div
                  key={a.id}
                  style={{
                    border: '1px solid var(--kb-line-soft, #f3f4f6)',
                    borderRadius: 8,
                    padding: 12,
                    background: 'var(--kb-surface-2, #f9fafb)',
                  }}
                >
                  <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                    {onOpenNode ? (
                      <button
                        type="button"
                        onClick={() => onOpenNode('document', a.id)}
                        style={{ background: 'none', border: 'none', padding: 0, color: 'var(--kb-accent, #1d4ed8)', cursor: 'pointer', fontWeight: 600 }}
                      >
                        {titleById.get(a.id) ?? a.id} ↗
                      </button>
                    ) : (
                      titleById.get(a.id) ?? a.id
                    )}
                  </div>
                  <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8, fontSize: 12.5 }}>
                    {Object.entries(a.fiveW2H).map(([k, v]) => (
                      <div key={k}>
                        <dt style={{ fontWeight: 600, color: 'var(--kb-ink-3, #6b7280)' }}>{k}</dt>
                        <dd style={{ margin: '2px 0 0', color: 'var(--kb-ink, #111827)' }}>{v}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
            </div>
          ) : fiveW2HList.length > 0 ? (
            <pre style={{ fontSize: 12, background: 'var(--kb-surface-2, #f9fafb)', padding: 12, borderRadius: 6, overflow: 'auto' }}>
              {JSON.stringify(fiveW2HList, null, 2)}
            </pre>
          ) : (
            <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>
              当前成员尚无预计算的 5W2H 数据（待归档文档富化或 A4.2 综述开启后自动呈现）。
            </div>
          )}
        </section>
      )}

      {/* 6. 共识分歧 */}
      {activeTab === 'consensus' && (
        <section style={cardStyle}>
          <h2 style={{ fontSize: 15, margin: '0 0 12px' }}>共识与分歧</h2>
          {consensusFromRich.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {consensusFromRich.map((a) => (
                <div
                  key={a.id}
                  style={{
                    border: '1px solid var(--kb-line-soft, #f3f4f6)',
                    borderRadius: 8,
                    padding: 12,
                    background: 'var(--kb-surface-2, #f9fafb)',
                    fontSize: 13,
                  }}
                >
                  <div style={{ fontWeight: 600, marginBottom: 6 }}>{titleById.get(a.id) ?? a.id}</div>
                  {a.consensus.length > 0 && (
                    <div style={{ marginBottom: 4 }}>
                      <strong style={{ color: 'var(--kb-sage, #166534)' }}>共识：</strong>
                      {a.consensus.join('；')}
                    </div>
                  )}
                  {a.divergence.length > 0 && (
                    <div style={{ marginBottom: 4 }}>
                      <strong style={{ color: 'var(--kb-amber, #b45309)' }}>分歧：</strong>
                      {a.divergence.join('；')}
                    </div>
                  )}
                  {a.tensions.length > 0 && (
                    <div>
                      <strong style={{ color: 'var(--kb-rose, #b91c1c)' }}>张力：</strong>
                      {a.tensions.join('；')}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : consensusItems.length > 0 ? (
            <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
              {consensusItems.map((c, idx) => (
                <li key={idx}>
                  <strong>{c.stance || c.topic || '观点'}：</strong>
                  <span>{c.summary || '—'}</span>
                </li>
              ))}
            </ul>
          ) : (
            <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>当前主题尚未检索到跨源共识或分歧记录。</div>
          )}
        </section>
      )}

      {/* 7. 事实核查 */}
      {activeTab === 'factCheck' && (
        <section style={cardStyle}>
          <h2 style={{ fontSize: 15, margin: '0 0 12px' }}>事实核查</h2>
          {claimsFromRich.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {claimsFromRich.map((a) => (
                <div
                  key={a.id}
                  style={{
                    border: '1px solid var(--kb-line-soft, #f3f4f6)',
                    borderRadius: 8,
                    padding: 12,
                    background: 'var(--kb-surface-2, #f9fafb)',
                    fontSize: 13,
                  }}
                >
                  <div style={{ fontWeight: 600, marginBottom: 6 }}>{titleById.get(a.id) ?? a.id}</div>
                  <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {a.claims.map((c, idx) => (
                      <li key={idx}>
                        <span
                          style={{
                            fontSize: 11,
                            padding: '1px 6px',
                            borderRadius: 4,
                            background: 'var(--kb-amber-soft, #fef3c7)',
                            color: 'var(--kb-amber, #92400e)',
                            marginRight: 6,
                          }}
                        >
                          {c.status}
                        </span>
                        <span>{c.claim}</span>
                        {c.evidence && (
                          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginTop: 2 }}>{c.evidence}</div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ) : factCheckList.length > 0 ? (
            <pre style={{ fontSize: 12, background: 'var(--kb-surface-2, #f9fafb)', padding: 12, borderRadius: 6, overflow: 'auto' }}>
              {JSON.stringify(factCheckList, null, 2)}
            </pre>
          ) : (
            <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>
              当前成员尚无预计算的事实核查记录（待归档富化或 A4.2 综述开启后呈现）。
            </div>
          )}
        </section>
      )}

      {/* 8. 相关文档 */}
      {activeTab === 'relatedDocs' && (
        <section style={cardStyle}>
          <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>
            相关文档（{(richDetail?.documents?.length ?? 0) > 0 ? richDetail!.documents.length : docMembers.length} 份）
          </h2>
          {(richDetail?.documents?.length ?? 0) > 0 ? (
            <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
              {richDetail!.documents.map((d) => (
                <li key={`${d.id}-${d.lineKey}`}>
                  {onOpenNode ? (
                    <button
                      type="button"
                      onClick={() => onOpenNode('document', d.id)}
                      style={{ background: 'none', border: 'none', padding: 0, color: 'var(--kb-accent, #1d4ed8)', cursor: 'pointer', fontWeight: 500 }}
                    >
                      {d.title || d.id}
                    </button>
                  ) : (
                    <span>{d.title || d.id}</span>
                  )}
                  <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>
                    {d.relation} ·{' '}
                    <button
                      type="button"
                      onClick={() => onOpenStoryline?.(d.lineKey)}
                      style={{ background: 'none', border: 'none', padding: 0, color: 'var(--kb-accent, #1d4ed8)', cursor: 'pointer', fontSize: 12 }}
                    >
                      {d.lineLabel}
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          ) : docMembers.length === 0 ? (
            <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>本故事线暂未关联文档类型成员。</div>
          ) : (
            <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
              {docMembers.map((d) => (
                <li key={d.id}>
                  {onOpenNode ? (
                    <button
                      type="button"
                      onClick={() => onOpenNode('document', d.id)}
                      style={{ background: 'none', border: 'none', padding: 0, color: 'var(--kb-accent, #1d4ed8)', cursor: 'pointer', fontWeight: 500 }}
                    >
                      {d.title || d.id}
                    </button>
                  ) : (
                    <span>{d.title || d.id}</span>
                  )}
                  <span style={{ marginLeft: 8, color: 'var(--kb-ink-3, #6b7280)' }}>{d.at ? d.at.slice(0, 10) : '无日期'}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
