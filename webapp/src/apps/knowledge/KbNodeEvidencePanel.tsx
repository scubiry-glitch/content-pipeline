// webapp/src/apps/knowledge/KbNodeEvidencePanel.tsx
// /kb 节点详情增强：原始 L1 摘录 / 上游来源 / 5W2H / 共识分歧 / 事实核查 / 故事线归属调整 / 讨论深挖
import React, { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { meetingDetailLink, nodeLink, storyLink } from '../../shared/appLinks';
import { knowledgeReturn, withKnowledgeReturn } from '../../shared/knowledgeReturn';
import { knowledgeRequest } from './knowledgeApi';
import { boardUrl, tierLabel, type BoardContext } from './OperationsControls';
import type { KnowledgeSourceKind } from './pivotModel';
import { storiesApi } from './storiesApi';

export interface NodeEvidenceLine {
  key: string;
  label: string;
  subjects: string[];
}

export interface NodeEvidenceData {
  node: {
    id: string;
    kind: KnowledgeSourceKind;
    title: string;
    at: string | null;
    signalTier: string | null;
    pinned: boolean;
    lineKeys: string[];
    subjects: string[];
    facets: string[];
    reviewReason: string | null;
  };
  lines: NodeEvidenceLine[];
  choices: { key: string; label: string }[];
  editable: boolean;
  summary: string;
  upstream: { id: string; label: string }[];
  points: { unit: string; index: number; text: string }[];
  analysis: {
    fiveW2H: Record<string, string>;
    consensus: string[];
    divergence: string[];
    tensions: string[];
    claims: { claim: string; status: string; evidence: string }[];
  };
}

const cardStyle: React.CSSProperties = {
  border: '1px solid var(--kb-line, #e5e7eb)',
  borderRadius: 10,
  padding: 14,
  background: 'var(--kb-surface, #ffffff)',
};

const btnStyle: React.CSSProperties = {
  fontSize: 12,
  padding: '4px 10px',
  borderRadius: 6,
  border: '1px solid var(--kb-line, #d1d5db)',
  background: 'var(--kb-surface, #ffffff)',
  color: 'var(--kb-ink-2, #374151)',
  cursor: 'pointer',
};

const DIMENSIONS: Record<string, string> = {
  who: '参与方',
  what: '事项',
  when: '时间',
  where: '地点',
  why: '原因',
  how: '方式',
  howMuch: '规模',
};

const UNIT_LABELS: Record<string, string> = {
  paragraph: '段落',
  page: '页',
  slide: '幻灯片',
};

export function KbNodeEvidenceSection({
  ctx,
  nodeId,
  kind,
  onMembershipChanged,
}: {
  ctx: BoardContext;
  nodeId: string;
  kind: KnowledgeSourceKind;
  onMembershipChanged?: () => void;
}) {
  const location = useLocation();
  const from = location.pathname + location.search + location.hash;
  const [data, setData] = useState<NodeEvidenceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [targetLine, setTargetLine] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const load = useCallback(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    knowledgeRequest<{ data: NodeEvidenceData }>(
      boardUrl(`nodes/${encodeURIComponent(nodeId)}/evidence`, ctx, { kind }),
      'GET',
      controller.signal,
    )
      .then((res) => {
        if (!controller.signal.aborted) setData(res.data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [ctx.workspaceId, ctx.scopeId, nodeId, kind]);

  useEffect(() => load(), [load]);

  const mutateMembership = async (lineKey: string, included: boolean, label: string) => {
    setBusy(true);
    setStatusMsg(null);
    try {
      await storiesApi.save(ctx, lineKey, 'members', { kind, id: nodeId, included });
      setStatusMsg(included ? `已纳入故事线「${label}」` : `已从「${label}」移出`);
      load();
      onMembershipChanged?.();
    } catch (e) {
      setStatusMsg(`操作失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  if (loading && !data) {
    return (
      <section style={cardStyle}>
        <div style={{ fontSize: 13, color: 'var(--kb-ink-3, #6b7280)' }}>正在加载 L1 原文摘录与深度分析…</div>
      </section>
    );
  }
  if (error) {
    return (
      <section style={cardStyle}>
        <div role="alert" style={{ fontSize: 13, color: 'var(--kb-rose, #b91c1c)' }}>
          证据详情加载失败：{error}
        </div>
      </section>
    );
  }
  if (!data) return null;

  const { analysis } = data;
  const available = data.choices.filter((c) => !data.node.lineKeys.includes(c.key));
  const selectedNext = available.find((l) => l.key === targetLine) ?? available[0] ?? null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* 原始信息与 L1 摘录 + 上游来源 */}
      <section style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
          <h3 style={{ fontSize: 15, margin: 0, color: 'var(--kb-ink, #111827)' }}>原始信息与上游来源</h3>
          {kind === 'document' && (
            <Link
              to={`/assets/${encodeURIComponent(nodeId)}`}
              style={{
                fontSize: 12,
                padding: '3px 10px',
                borderRadius: 6,
                border: '1px solid var(--kb-line, #d1d5db)',
                color: 'var(--kb-accent, #1d4ed8)',
                textDecoration: 'none',
                fontWeight: 500,
              }}
            >
              打开素材原文 ↗
            </Link>
          )}
        </div>
        {data.summary && (
          <p style={{ margin: '0 0 10px', fontSize: 13, lineHeight: 1.65, color: 'var(--kb-ink, #111827)' }}>
            {data.summary}
          </p>
        )}
        {data.points.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
            {data.points.map((p, i) => (
              <blockquote
                key={i}
                style={{
                  margin: 0,
                  padding: '8px 12px',
                  borderLeft: '3px solid var(--kb-accent, #2563eb)',
                  borderRadius: '0 6px 6px 0',
                  background: 'var(--kb-surface-2, #f9fafb)',
                  fontSize: 13,
                  lineHeight: 1.6,
                  color: 'var(--kb-ink, #111827)',
                }}
              >
                <div>{p.text}</div>
                <footer style={{ marginTop: 4, fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>
                  {UNIT_LABELS[p.unit] ?? p.unit} {p.index}
                </footer>
              </blockquote>
            ))}
          </div>
        )}
        <div>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--kb-ink-2, #4b5563)', marginBottom: 6 }}>
            上游引用（{data.upstream.length}）
          </div>
          {data.upstream.length > 0 ? (
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: 'var(--kb-ink-2, #4b5563)' }}>
              {data.upstream.map((u) => (
                <li key={u.id} style={{ margin: '3px 0' }}>
                  {(kind === 'meeting_question' || kind === 'meeting_signal') && u.id ? (
                    <Link to={withKnowledgeReturn(meetingDetailLink(u.id), from)} className="kb-story-meeting">
                      {u.label || '来源会议'} <span>查看原会议 →</span>
                    </Link>
                  ) : (
                    <span title={u.id}>{u.label || u.id}</span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>暂无上游记录。</div>
          )}
        </div>
      </section>

      {/* 分析综合：5W2H / 共识与分歧 / 事实核查 */}
      <section style={cardStyle}>
        <h3 style={{ fontSize: 15, margin: '0 0 10px', color: 'var(--kb-ink, #111827)' }}>预计算分析综合</h3>

        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--kb-ink-2, #4b5563)', marginBottom: 6 }}>5W2H 要素</div>
          {Object.keys(analysis.fiveW2H).length > 0 ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
              {Object.entries(analysis.fiveW2H).map(([k, v]) => (
                <div
                  key={k}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 6,
                    background: 'var(--kb-surface-2, #f9fafb)',
                    border: '1px solid var(--kb-line-soft, #f3f4f6)',
                    fontSize: 12,
                  }}
                >
                  <div style={{ fontWeight: 600, color: 'var(--kb-ink-3, #6b7280)', marginBottom: 2 }}>
                    {DIMENSIONS[k] ?? k}
                  </div>
                  <div style={{ color: 'var(--kb-ink, #111827)', lineHeight: 1.45 }}>{v}</div>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>暂无 5W2H 记录。</div>
          )}
        </div>

        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--kb-ink-2, #4b5563)', marginBottom: 6 }}>共识、分歧与张力</div>
          {analysis.consensus.length === 0 && analysis.divergence.length === 0 && analysis.tensions.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>暂无共识/分歧记录。</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {analysis.consensus.map((text, idx) => (
                <div key={`c-${idx}`} style={{ fontSize: 13, padding: '6px 10px', borderRadius: 6, background: 'var(--kb-sage-soft, #ecfdf5)', color: 'var(--kb-sage, #047857)' }}>
                  <strong>共识 · </strong>{text}
                </div>
              ))}
              {analysis.divergence.map((text, idx) => (
                <div key={`d-${idx}`} style={{ fontSize: 13, padding: '6px 10px', borderRadius: 6, background: 'var(--kb-amber-soft, #fef3c7)', color: 'var(--kb-amber, #b45309)' }}>
                  <strong>分歧 · </strong>{text}
                </div>
              ))}
              {analysis.tensions.map((text, idx) => (
                <div key={`t-${idx}`} style={{ fontSize: 13, padding: '6px 10px', borderRadius: 6, background: 'var(--kb-rose-soft, #fef2f2)', color: 'var(--kb-rose, #b91c1c)' }}>
                  <strong>张力 · </strong>{text}
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--kb-ink-2, #4b5563)', marginBottom: 6 }}>
            事实核查（{analysis.claims.length}）
          </div>
          {analysis.claims.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {analysis.claims.map((c, idx) => (
                <div
                  key={idx}
                  style={{
                    fontSize: 12,
                    padding: '8px 10px',
                    borderRadius: 6,
                    border: '1px solid var(--kb-line-soft, #f3f4f6)',
                    background: 'var(--kb-surface-2, #f9fafb)',
                  }}
                >
                  <div style={{ fontWeight: 600, color: 'var(--kb-ink, #111827)' }}>
                    {c.claim}
                    <span
                      style={{
                        marginLeft: 8,
                        fontSize: 11,
                        padding: '1px 6px',
                        borderRadius: 999,
                        background: 'var(--kb-accent-soft, #eff6ff)',
                        color: 'var(--kb-accent, #1d4ed8)',
                      }}
                    >
                      {c.status}
                    </span>
                  </div>
                  {c.evidence && (
                    <div style={{ marginTop: 4, color: 'var(--kb-ink-2, #4b5563)' }}>{c.evidence}</div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>暂无主张及核查记录。</div>
          )}
        </div>
      </section>

      {/* 节点关系与人工调整故事线 */}
      <section style={cardStyle}>
        <h3 style={{ fontSize: 15, margin: '0 0 10px', color: 'var(--kb-ink, #111827)' }}>
          故事线归属与人工调整（{data.lines.length} 条）
        </h3>
        {data.lines.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--kb-ink-3, #6b7280)', marginBottom: 10 }}>当前待归属。</div>
        ) : (
          <ul style={{ listStyle: 'none', margin: '0 0 12px', padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {data.lines.map((l) => (
              <li
                key={l.key}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  flexWrap: 'wrap',
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: 'var(--kb-surface-2, #f9fafb)',
                  border: '1px solid var(--kb-line-soft, #f3f4f6)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Link
                    to={storyLink(l.key, { scopeId: ctx.scopeId })}
                    style={{ fontSize: 13, fontWeight: 600, color: 'var(--kb-accent, #1d4ed8)', textDecoration: 'none' }}
                  >
                    {l.label}
                  </Link>
                  {l.subjects.map((s) => (
                    <span
                      key={s}
                      style={{
                        fontSize: 11,
                        padding: '1px 7px',
                        borderRadius: 999,
                        background: 'var(--kb-surface, #ffffff)',
                        border: '1px solid var(--kb-line, #e5e7eb)',
                        color: 'var(--kb-ink-2, #4b5563)',
                      }}
                    >
                      {s}
                    </span>
                  ))}
                </div>
                {data.editable && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => mutateMembership(l.key, false, l.label)}
                    style={{
                      ...btnStyle,
                      color: 'var(--kb-rose, #b91c1c)',
                      borderColor: 'var(--kb-rose-soft, #fecaca)',
                      background: 'var(--kb-rose-soft, #fef2f2)',
                    }}
                  >
                    从此线移出
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}

        {data.editable && selectedNext ? (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ fontSize: 12, color: 'var(--kb-ink-2, #4b5563)' }}>
              加入故事线：
              <select
                value={selectedNext.key}
                onChange={(e) => setTargetLine(e.target.value)}
                style={{
                  marginLeft: 6,
                  padding: '5px 8px',
                  borderRadius: 6,
                  border: '1px solid var(--kb-line, #d1d5db)',
                  background: 'var(--kb-surface, #ffffff)',
                  color: 'var(--kb-ink, #111827)',
                  fontSize: 12,
                  maxWidth: 280,
                }}
              >
                {available.map((l) => (
                  <option key={l.key} value={l.key}>
                    {l.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() => mutateMembership(selectedNext.key, true, selectedNext.label)}
              style={{
                ...btnStyle,
                background: 'var(--kb-accent, #2563eb)',
                color: 'var(--kb-on-accent, #ffffff)',
                border: 'none',
                fontWeight: 600,
              }}
            >
              {busy ? '处理中…' : '确认纳入'}
            </button>
          </div>
        ) : (
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>
            {data.editable ? '暂无其他可加入的故事线。' : '当前工作区尚未启用故事线成员调整。'}
          </div>
        )}

        {statusMsg && (
          <div role="status" style={{ marginTop: 8, fontSize: 12, color: 'var(--kb-sage, #047857)' }}>
            {statusMsg}
          </div>
        )}
      </section>
    </div>
  );
}

/* ---------- 讨论深挖（/kb 主题版） ---------- */
type DiscussionGroup = 'decisions' | 'goals' | 'agreements' | 'divergences' | 'tensions';
interface DiscussionEvidence {
  id: number;
  field: string;
  location: string;
  text: string;
  parties?: string[];
  positions?: { stance: string; holders: string[] }[];
  intensity?: string;
}
interface DiscussionAnalysisData {
  score5: number | null;
  signalTier: string | null;
  scoreSource: string;
  distilledSummary: string;
  jobStatus: string;
  refs: Record<DiscussionGroup | 'summary', number[]>;
  evidence: DiscussionEvidence[];
  relatedDocuments: { id: string; title: string; sharedTerms: string[] }[];
}

const DISCUSSION_GROUP_LABELS: Record<DiscussionGroup, string> = {
  decisions: '决策',
  goals: '目标',
  agreements: '共识',
  divergences: '分歧',
  tensions: '张力',
};

const DISCUSSION_STATUS_LABELS: Record<string, string> = {
  disabled: '当前工作区已关闭模型分析',
  limited: '今日模型配额已用完',
  failed: '模型分析失败，已显示原文摘录',
  changed: '来源已更新，已显示最新摘录',
  cached: '已读取缓存分析',
  empty: '暂无可分析的摘录',
  in_flight: '分析进行中',
  generated: '已生成分析',
};

const SCORE_SOURCE_LABELS: Record<string, string> = {
  rule: '规则评分',
  stored: '已有评分',
  model: '模型评分',
};

export function KbDiscussionDeepDive({ ctx, id }: { ctx: BoardContext; id: string }) {
  const [params] = useSearchParams();
  const back = knowledgeReturn(params);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<DiscussionAnalysisData | null>(null);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const q = new URLSearchParams({ workspaceId: ctx.workspaceId });
  if (ctx.scopeId) q.set('scopeId', ctx.scopeId);
  const url = `/content-library/discussions/${encodeURIComponent(id)}/evidence-analysis?${q}`;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    knowledgeRequest<DiscussionAnalysisData>(url, 'GET', controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setData(res);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [open, url]);

  const handleGenerate = async () => {
    setGenerating(true);
    setError(null);
    try {
      const res = await knowledgeRequest<DiscussionAnalysisData>(url, 'POST');
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setGenerating(false);
    }
  };

  const entryMap = new Map((data?.evidence ?? []).map((e) => [e.id, e]));
  const renderExcerpts = (ids: number[] | undefined) => {
    const items = (ids ?? []).map((eid) => entryMap.get(eid)).filter((v): v is DiscussionEvidence => Boolean(v));
    if (items.length === 0) return <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>暂无摘录。</div>;
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {items.map((e) => (
          <blockquote
            key={e.id}
            style={{
              margin: 0,
              padding: '8px 10px',
              borderLeft: '3px solid var(--kb-accent, #2563eb)',
              background: 'var(--kb-surface-2, #f9fafb)',
              borderRadius: '0 6px 6px 0',
              fontSize: 12,
              lineHeight: 1.55,
              color: 'var(--kb-ink, #111827)',
            }}
          >
            <div>{e.text}</div>
            {e.parties && e.parties.length > 0 && (
              <div style={{ marginTop: 4, color: 'var(--kb-ink-2, #4b5563)' }}>参与方：{e.parties.join('、')}</div>
            )}
            {e.positions?.map((p, idx) => (
              <div key={idx} style={{ marginTop: 2, color: 'var(--kb-ink-2, #4b5563)' }}>
                {p.stance} · {p.holders.join('、')}
              </div>
            ))}
            {e.intensity && (
              <div style={{ marginTop: 2, color: 'var(--kb-amber, #b45309)' }}>强度：{e.intensity}</div>
            )}
            <footer style={{ marginTop: 4, fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>
              [{e.id}] {e.field} · {e.location}
            </footer>
          </blockquote>
        ))}
      </div>
    );
  };

  return (
    <section style={cardStyle}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div>
          <h3 style={{ fontSize: 15, margin: 0, color: 'var(--kb-ink, #111827)' }}>讨论深挖</h3>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginTop: 2 }}>
            按需提炼群讨论中的决策、目标、共识、分歧、张力及关联文档
          </div>
        </div>
        <button
          type="button"
          aria-label="查看讨论深挖"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          style={btnStyle}
        >
          {open ? '收起讨论深挖' : '展开讨论深挖'}
        </button>
      </div>

      {open && (
        <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {error && (
            <div role="alert" style={{ fontSize: 12, color: 'var(--kb-rose, #b91c1c)' }}>
              {error}
            </div>
          )}
          {loading && !data && (
            <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>加载讨论摘录中…</div>
          )}
          {data && (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ fontSize: 12, color: 'var(--kb-ink-2, #4b5563)' }}>
                  评分 <strong>{data.score5 ?? '待评'}</strong> · {tierLabel(data.signalTier)} ·{' '}
                  {SCORE_SOURCE_LABELS[data.scoreSource] ?? data.scoreSource}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span role="status" style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>
                    {generating ? '正在分析…' : (DISCUSSION_STATUS_LABELS[data.jobStatus] ?? data.jobStatus)}
                  </span>
                  <button
                    type="button"
                    aria-label="生成深挖分析"
                    onClick={handleGenerate}
                    disabled={generating || data.evidence.length === 0}
                    style={{
                      ...btnStyle,
                      background: 'var(--kb-accent, #2563eb)',
                      color: 'var(--kb-on-accent, #ffffff)',
                      border: 'none',
                      fontWeight: 600,
                      opacity: generating || data.evidence.length === 0 ? 0.6 : 1,
                    }}
                  >
                    {generating ? '分析中…' : '生成深挖分析'}
                  </button>
                </div>
              </div>

              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.65, color: 'var(--kb-ink, #111827)' }}>
                {data.distilledSummary || '暂无讨论摘录。'}
              </p>
              {data.refs.summary?.length > 0 && renderExcerpts(data.refs.summary)}

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(260px, 100%), 1fr))', gap: 10 }}>
                {(Object.keys(DISCUSSION_GROUP_LABELS) as DiscussionGroup[]).map((group) => (
                  <div
                    key={group}
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      border: '1px solid var(--kb-line-soft, #f3f4f6)',
                      background: 'var(--kb-surface, #ffffff)',
                    }}
                  >
                    <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, color: 'var(--kb-ink, #111827)' }}>
                      {DISCUSSION_GROUP_LABELS[group]}
                    </div>
                    {renderExcerpts(data.refs[group])}
                  </div>
                ))}
              </div>

              <div>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, color: 'var(--kb-ink, #111827)' }}>
                  相关文档（{data.relatedDocuments.length}）
                </div>
                {data.relatedDocuments.length > 0 ? (
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
                    {data.relatedDocuments.map((doc) => (
                      <li key={doc.id} style={{ margin: '4px 0' }}>
                        <Link
                          to={withKnowledgeReturn(nodeLink(doc.id, 'document', ctx.scopeId), back?.to ?? '')}
                          style={{ color: 'var(--kb-accent, #1d4ed8)', textDecoration: 'none', fontWeight: 500 }}
                        >
                          {doc.title}
                        </Link>
                        {doc.sharedTerms.length > 0 && (
                          <span style={{ marginLeft: 6, color: 'var(--kb-ink-3, #6b7280)' }}>
                            · {doc.sharedTerms.join('、')}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>暂无匹配文档。</div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
