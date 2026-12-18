// webapp/src/apps/knowledge/StorylineDetailView.tsx
// 纯渲染层：故事线详情 5 组页签（总览 / 时间线与因果 / 证据成员 / 分析洞察 / 相关文档）
import React, { Fragment, useMemo, useState } from 'react';
import { DIAGNOSTIC_BY_KEY } from './graphModel';
import { formatPivotCellLabel } from './pivotModel';
import { CausalSpine } from './CausalSpine';
import { SpineViews, type SpineMode } from './SpineViews';
import { tidyStorylineMembers } from './storylineMembers';
import { cleanDisplayTitle } from './evidenceNoise';
import type { Detail as RichStorylineDetail } from './storiesApi';
import {
  STORYLINE_DETAIL_TABS,
  analysisSectionOfTab,
  mergeMemberDates,
  parseDetailTab,
  sortStorylineMembersByTime,
  unifyCausalEdges,
  type StorylineAnalysisSection,
  type StorylineCausalEdge,
  type StorylineConsensusItem,
  type StorylineDetailData,
  type StorylineDetailTabKey,
  type StorylineGoalView,
} from './storylinesModel';

export interface StorylineDetailViewProps {
  detail: StorylineDetailData;
  /** 原始 URL 上的 tab 值；旧值（timeline/causality/fiveW2H…）会被映射到新分组 */
  activeTab: StorylineDetailTabKey | string;
  onSelectTab: (tab: StorylineDetailTabKey) => void;
  goal: StorylineGoalView | null;
  causalityEdges: StorylineCausalEdge[];
  consensusItems: StorylineConsensusItem[];
  onSaveGoal: (goalText: string, confirmed: boolean) => void;
  savingGoal?: boolean;
  onOpenNode?: (kind: string, id: string) => void;
  onOpenStoryline?: (lineKey: string) => void;
  richDetail?: RichStorylineDetail | null;
  onNameStages?: () => void;
  stagesBusy?: boolean;
  stagesNote?: string | null;
  modelStages?: { at?: string; name: string; summary: string }[] | null;
  summarySlot?: React.ReactNode;
  memberAdderSlot?: React.ReactNode;
  onRemoveMember?: (kind: 'document' | 'discussion' | 'meeting_question' | 'meeting_signal', id: string) => void;
  removingMemberKey?: string | null;
}

const cardStyle: React.CSSProperties = {
  border: '1px solid var(--kb-line, #e5e7eb)',
  borderRadius: 10,
  padding: 16,
  background: 'var(--kb-surface, #ffffff)',
};

interface ResolvedMemberRef {
  kind: string | null;
  id: string;
  title: string;
  at: string | null;
}

function buildMemberLookup(
  detail: StorylineDetailData,
  richDetail?: RichStorylineDetail | null,
): Map<string, ResolvedMemberRef> {
  const map = new Map<string, ResolvedMemberRef>();
  const put = (m: ResolvedMemberRef, extraKey?: string) => {
    if (m.kind) {
      map.set(JSON.stringify([m.kind, m.id]), m);
      map.set(`${m.kind}:${m.id}`, m);
    }
    if (extraKey) map.set(extraKey, m);
    if (!map.has(m.id)) map.set(m.id, m);
  };
  for (const m of detail.members) {
    put({ kind: m.kind, id: m.id, title: m.title || m.id, at: m.at ?? null });
  }
  for (const m of richDetail?.members ?? []) {
    put({ kind: m.kind, id: m.id, title: m.title || m.id, at: m.at ?? null }, m.key);
  }
  return map;
}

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
  onNameStages,
  stagesBusy = false,
  stagesNote,
  modelStages,
  summarySlot,
  memberAdderSlot,
  onRemoveMember,
  removingMemberKey,
}: StorylineDetailViewProps) {
  const [goalDraft, setGoalDraft] = useState(goal?.goal ?? richDetail?.goal?.text ?? '');
  const [diagOpen, setDiagOpen] = useState(false);
  const [hoverRow, setHoverRow] = useState<string | null>(null);
  const activeGroup = parseDetailTab(activeTab);
  const analysisFirst = analysisSectionOfTab(activeTab);
  const analysisOrder: StorylineAnalysisSection[] = analysisFirst
    ? [analysisFirst, ...(['fiveW2H', 'consensus', 'factCheck'] as const).filter((k) => k !== analysisFirst)]
    : (['fiveW2H', 'consensus', 'factCheck'] as const).filter((k) => k !== analysisFirst);
  // 成员不带 at 时（/storylines/:key 接口不返回日期）用 richDetail 的日期补齐，脊线与成员表共用
  const mergedMembers = useMemo(
    () => mergeMemberDates(detail.members, richDetail?.members),
    [detail.members, richDetail],
  );
  const spineDetail = useMemo(
    () => (richDetail ? { ...detail, members: mergedMembers } : detail),
    [detail, mergedMembers, richDetail],
  );
  const orderedMembers = sortStorylineMembersByTime(mergedMembers);
  const docMembers = orderedMembers.filter((m) => m.kind === 'document');
  const unifiedEdges = useMemo(
    () => unifyCausalEdges(causalityEdges, richDetail?.causality?.edges),
    [causalityEdges, richDetail],
  );
  const [mode, setMode] = useState<SpineMode>(activeTab === 'causality' ? 'causal' : 'timeline');
  const shown = useMemo(() => tidyStorylineMembers(richDetail?.members ?? mergedMembers), [richDetail, mergedMembers]);
  // 只把 warn 级 flag 当异常；info/muted 级的颜色隐含即可
  const warnFlags = detail.flags.filter((f) => DIAGNOSTIC_BY_KEY[f]?.tone === 'warn');
  const otherFlags = detail.flags.filter((f) => DIAGNOSTIC_BY_KEY[f]?.tone !== 'warn');
  const memberLookup = buildMemberLookup(detail, richDetail);
  const documentTitle = (id: string) => memberLookup.get(`document:${id}`)?.title ?? id;
  const richAnalysis = richDetail?.analysis ?? [];
  const fiveW2HFromRich = richAnalysis.filter((a) => Object.keys(a.fiveW2H ?? {}).length > 0);
  const consensusFromRich = richAnalysis.filter(
    (a) => (a.consensus?.length ?? 0) > 0 || (a.divergence?.length ?? 0) > 0 || (a.tensions?.length ?? 0) > 0,
  );
  const claimsFromRich = richAnalysis.filter((a) => (a.claims?.length ?? 0) > 0);
  const fiveW2HList = detail.members.map((m) => m.enrichment?.fiveW2H).filter(Boolean) as Record<string, unknown>[];
  const factCheckList = detail.members.map((m) => m.enrichment?.factCheck).filter(Boolean) as Record<string, unknown>[];

  // 三个分析小节：按深链顺序真实重排 DOM（不依赖 CSS order）
  const analysisSections: Record<StorylineAnalysisSection, React.ReactNode> = {
    fiveW2H: (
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
                        {documentTitle(a.id)} ↗
                      </button>
                    ) : (
                      documentTitle(a.id)
                    )}
                  </div>
                  <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(220px, 100%), 1fr))', gap: 8, fontSize: 12.5 }}>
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
    ),
    consensus: (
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
                  <div style={{ fontWeight: 600, marginBottom: 6 }}>{documentTitle(a.id)}</div>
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
    ),
    factCheck: (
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
                  <div style={{ fontWeight: 600, marginBottom: 6 }}>{documentTitle(a.id)}</div>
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
    ),
  };

  return (
    <div>
      {/* 5 组页签栏 */}
      <div
        role="tablist"
        aria-label="故事线详情视图"
        style={{ display: 'flex', gap: 6, flexWrap: 'wrap', borderBottom: '1px solid var(--kb-line, #e5e7eb)', paddingBottom: 10, marginBottom: 14 }}
      >
        {STORYLINE_DETAIL_TABS.map((t) => {
          const active = activeGroup === t.key;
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

      {/* 1. 总览 + 目标人工确认 */}
      {activeGroup === 'overview' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <section style={cardStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
              <h2 style={{ fontSize: 16, margin: 0 }}>故事线目标</h2>
              {goal?.confirmed || richDetail?.goal?.confirmed ? (
                <span
                  style={{ fontSize: 12, padding: '2px 8px', borderRadius: 999, background: 'var(--kb-sage-soft, #ecfdf5)', color: 'var(--kb-sage, #047857)', border: '1px solid var(--kb-sage-soft, #a7f3d0)', fontWeight: 600 }}
                  title="人工确认后，自动改稿不会覆盖此目标；需再次编辑并保存才会更新"
                >
                  已确认
                </span>
              ) : (
                <span style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>尚未确认</span>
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

          {/* 诊断：默认只露异常项，其余收进「详情」 */}
          <section style={cardStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <h2 style={{ fontSize: 15, margin: 0 }}>诊断与信号</h2>
              <button
                type="button"
                aria-expanded={diagOpen}
                onClick={() => setDiagOpen((v) => !v)}
                style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}
              >
                {diagOpen ? '收起' : '详情'}
              </button>
            </div>
            {warnFlags.length > 0 ? (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
                {warnFlags.map((f) => (
                  <span
                    key={f}
                    style={{
                      fontSize: 12,
                      padding: '2px 8px',
                      borderRadius: 999,
                      background: 'var(--kb-amber-soft)',
                      color: 'var(--kb-amber)',
                      border: '1px solid var(--kb-amber)',
                      fontWeight: 600,
                    }}
                  >
                    {DIAGNOSTIC_BY_KEY[f]?.label ?? f}
                  </span>
                ))}
              </div>
            ) : (
              <div style={{ marginTop: 8, fontSize: 13, color: 'var(--kb-ink-3, #6b7280)' }}>无异常信号。</div>
            )}
            {diagOpen && (
              <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13, color: 'var(--kb-ink-2, #374151)' }}>
                  <span>证据数：<strong>{detail.memberCount}</strong></span>
                  <span>高信号：<strong>{detail.signal.high}</strong></span>
                  <span>综合分：<strong>{detail.signal.score5.toFixed(2)}</strong>（{formatPivotCellLabel('signalTier', detail.signal.tier)}）</span>
                  <span>内容达标：<strong>{detail.content.qualified ? '达标' : `未达标（${detail.content.reasons.join('、') || '证据不足'}）`}</strong></span>
                </div>
                {otherFlags.length > 0 && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {otherFlags.map((f) => (
                      <span key={f} style={{ fontSize: 12, padding: '2px 8px', borderRadius: 999, background: 'var(--kb-surface-2, #f3f4f6)', color: 'var(--kb-ink-2, #374151)' }}>
                        {DIAGNOSTIC_BY_KEY[f]?.label ?? f}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>

          {summarySlot}
        </div>
      )}

      {/* 2. 业务阶段仅来自 evolution。旧接口只有时间组时仍可查看日期和时序边。 */}
      {activeGroup === 'timeline_causal' && (
        <>
          {richDetail?.causality?.evolution ? (
            <SpineViews
              key={detail.key}
              initialAllTimeline
              mode={mode}
              onChange={setMode}
              detail={{ label: detail.label, members: richDetail.members }}
              displayMembers={shown}
              edges={unifiedEdges}
              stages={[]}
              richDetail={richDetail}
              onOpenNode={onOpenNode}
              onOpenStoryline={onOpenStoryline}
            />
          ) : (
            <CausalSpine detail={spineDetail} edges={unifiedEdges} stages={[]} richDetail={richDetail}
              onOpenNode={onOpenNode} onOpenStoryline={onOpenStoryline} />
          )}
          {/* /stages 仍然按时间组生成摘要，不能按下标覆盖业务阶段。 */}
          {onNameStages && (
            <details style={{ marginTop: 12, fontSize: 13, color: 'var(--kb-ink-2)' }}>
              <summary style={{ cursor: 'pointer' }}>按时间组查看摘要</summary>
              <button type="button" disabled={stagesBusy} onClick={onNameStages}>
                {stagesBusy ? '生成中…' : '生成时间组摘要'}
              </button>
              {stagesNote && <span role="status"> {stagesNote}</span>}
              {modelStages?.map((item, i) => (
                <p key={i}><strong>{item.at?.slice(0, 10)} {item.name}</strong> {item.summary}</p>
              ))}
            </details>
          )}
        </>
      )}

      {/* 3. 证据成员 */}
      {activeGroup === 'members' && (
        <section style={cardStyle}>
          <h2 style={{ fontSize: 15, margin: '0 0 12px' }}>证据成员（{mergedMembers.length}）</h2>
          {memberAdderSlot}
          {mergedMembers.length === 0 ? (
            <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>暂无成员节点。</div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--kb-line, #e5e7eb)', color: 'var(--kb-ink-3, #6b7280)' }}>
                  <th style={{ padding: '6px 8px' }}>类型</th>
                  <th style={{ padding: '6px 8px' }}>标题</th>
                  <th style={{ padding: '6px 8px' }}>日期</th>
                  {onRemoveMember && <th style={{ padding: '6px 8px', textAlign: 'right' }} />}
                </tr>
              </thead>
              <tbody>
                {mergedMembers.map((m) => {
                  const rowKey = `${m.kind}:${m.id}`;
                  const hovered = hoverRow === rowKey;
                  return (
                    <tr
                      key={rowKey}
                      onMouseEnter={() => setHoverRow(rowKey)}
                      onMouseLeave={() => setHoverRow((v) => (v === rowKey ? null : v))}
                      style={{ borderBottom: '1px solid var(--kb-line-soft, #f3f4f6)' }}
                    >
                      <td style={{ padding: '6px 8px', color: 'var(--kb-ink-2, #374151)' }}>{formatPivotCellLabel('nodeType', m.kind)}</td>
                      <td style={{ padding: '6px 8px' }}>
                        {onOpenNode ? (
                          <button
                            type="button"
                            onClick={() => onOpenNode(m.kind, m.id)}
                            style={{ background: 'none', border: 'none', padding: 0, color: 'var(--kb-accent, #1d4ed8)', cursor: 'pointer', textAlign: 'left' }}
                          >
                            {cleanDisplayTitle(m.title, m.id)}
                          </button>
                        ) : (
                          cleanDisplayTitle(m.title, m.id)
                        )}
                      </td>
                      <td style={{ padding: '6px 8px', color: 'var(--kb-ink-3, #6b7280)' }}>{m.at ? m.at.slice(0, 10) : '—'}</td>
                      {onRemoveMember && (
                        <td style={{ padding: '6px 8px', textAlign: 'right', width: 1, whiteSpace: 'nowrap' }}>
                          {/* 次要危险操作：只在 hover / 键盘聚焦时出现 */}
                          <button
                            type="button"
                            disabled={removingMemberKey === rowKey}
                            onClick={() => onRemoveMember(m.kind, m.id)}
                            className="kb-row-action"
                            style={{
                              fontSize: 12,
                              padding: '3px 8px',
                              border: '1px solid var(--kb-line, #d1d5db)',
                              background: 'transparent',
                              color: 'var(--kb-rose, #b91c1c)',
                              cursor: 'pointer',
                              opacity: hovered || removingMemberKey === rowKey ? 1 : 0,
                              transition: 'opacity 120ms ease',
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

      {/* 4. 分析洞察（5W2H + 共识分歧 + 事实核查），深链指定的小节排在最前 */}
      {activeGroup === 'analysis' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {analysisOrder.map((key) => (
            <Fragment key={key}>{analysisSections[key]}</Fragment>
          ))}
        </div>
      )}

      {/* 5. 相关文档 */}
      {activeGroup === 'relatedDocs' && (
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
