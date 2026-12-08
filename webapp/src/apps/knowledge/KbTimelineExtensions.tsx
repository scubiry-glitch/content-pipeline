// webapp/src/apps/knowledge/KbTimelineExtensions.tsx
// /kb 时间轴扩展视图：讨论时间链（按讨论 / 按日期）+ 自动时间链规则编辑器
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { newUuid } from '../../shared/newUuid';
import { ViewMetaBar } from '../../shared/ViewMetaBar';
import type { ViewMeta } from '../../shared/viewMeta';
import { useKnowledgeShell } from './KnowledgeShell';
import type { StoryContext } from './storiesApi';
import {
  timelineApi,
  type Chain,
  type ChainEvent,
  type Rule,
  type RuleFields,
  type RuleListing,
} from './timelineApi';

const cardStyle: React.CSSProperties = {
  border: '1px solid var(--kb-line, #e5e7eb)',
  borderRadius: 10,
  padding: 14,
  background: 'var(--kb-surface, #ffffff)',
};

const inputStyle: React.CSSProperties = {
  padding: '6px 10px',
  borderRadius: 6,
  border: '1px solid var(--kb-line, #d1d5db)',
  background: 'var(--kb-surface, #ffffff)',
  color: 'var(--kb-ink, #111827)',
  fontSize: 13,
};

const btnStyle: React.CSSProperties = {
  fontSize: 12,
  padding: '5px 11px',
  borderRadius: 6,
  border: '1px solid var(--kb-line, #d1d5db)',
  background: 'var(--kb-surface, #ffffff)',
  color: 'var(--kb-ink-2, #374151)',
  cursor: 'pointer',
};

const primaryBtnStyle: React.CSSProperties = {
  ...btnStyle,
  border: 'none',
  background: 'var(--kb-accent, #2563eb)',
  color: 'var(--kb-on-accent, #ffffff)',
  fontWeight: 600,
};

/* ---------- 讨论时间链 ---------- */
function ChainEventCard({ item }: { item: ChainEvent }) {
  const sections: ReadonlyArray<readonly [string, string[]]> = [
    ['新增事实', item.facts],
    ['决定', item.decisions],
    ['行动', item.actions],
    ['关联前因', item.causedBy],
    ['关联后续', item.ledTo],
  ];
  return (
    <article
      style={{
        padding: '10px 12px',
        borderRadius: 8,
        background: 'var(--kb-surface-2, #f9fafb)',
        border: '1px solid var(--kb-line-soft, #f3f4f6)',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
        <time style={{ fontSize: 11, fontWeight: 600, color: 'var(--kb-accent, #1d4ed8)', whiteSpace: 'nowrap' }}>
          {item.at?.slice(0, 10) ?? '日期未记录'}
        </time>
        <strong style={{ fontSize: 13, color: 'var(--kb-ink, #111827)' }}>
          {item.event || '讨论进展'}
        </strong>
      </div>
      {item.summary && (
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55, color: 'var(--kb-ink, #111827)' }}>
          {item.summary}
        </p>
      )}
      {sections
        .filter(([, vals]) => vals.length > 0)
        .map(([label, vals]) => (
          <div key={label} style={{ fontSize: 12 }}>
            <strong style={{ color: 'var(--kb-ink-2, #4b5563)' }}>{label}：</strong>
            <ul style={{ margin: '3px 0 0', paddingLeft: 18, color: 'var(--kb-ink, #111827)' }}>
              {vals.map((v, i) => (
                <li key={i} style={{ margin: '2px 0' }}>{v}</li>
              ))}
            </ul>
          </div>
        ))}
      {item.viewpoints.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          {item.viewpoints.map((v, i) => (
            <div key={i} style={{ fontSize: 12, color: 'var(--kb-ink-2, #4b5563)' }}>
              观点：{[v.author, v.stance, v.content].filter(Boolean).join(' · ')}
            </div>
          ))}
        </div>
      )}
      {item.tension && (
        <div style={{ fontSize: 12, padding: '4px 8px', borderRadius: 5, background: 'var(--kb-rose-soft, #fef2f2)', color: 'var(--kb-rose, #b91c1c)' }}>
          分歧：{item.tension}
        </div>
      )}
      {item.perspectiveShift && (
        <div style={{ fontSize: 12, padding: '4px 8px', borderRadius: 5, background: 'var(--kb-amber-soft, #fef3c7)', color: 'var(--kb-amber, #b45309)' }}>
          观点变化：{item.perspectiveShift}
        </div>
      )}
      {item.expertReview && (
        <div style={{ fontSize: 12, color: 'var(--kb-ink-2, #4b5563)' }}>
          点评：{[item.expertReview.author, item.expertReview.comment].filter(Boolean).join(' · ')}
        </div>
      )}
      {item.tracking.map((t, i) => (
        <div
          key={i}
          style={{
            fontSize: 12,
            padding: '6px 10px',
            borderRadius: 6,
            background: 'var(--kb-surface, #ffffff)',
            border: '1px solid var(--kb-line, #e5e7eb)',
          }}
        >
          <div style={{ fontWeight: 600, color: 'var(--kb-ink, #111827)' }}>决策追踪 · {t.decision}</div>
          {t.rationale && <div style={{ color: 'var(--kb-ink-2, #4b5563)', marginTop: 2 }}>{t.rationale}</div>}
          {(t.expectedDate || t.expectedOutcome) && (
            <div style={{ color: 'var(--kb-ink-3, #6b7280)', marginTop: 2 }}>
              预期：{[t.expectedDate, t.expectedOutcome].filter(Boolean).join(' · ')}
            </div>
          )}
          {(t.verifiedDate || t.actualOutcome) && (
            <div style={{ color: 'var(--kb-sage, #047857)', marginTop: 2 }}>
              核对：{[t.verifiedDate, t.actualOutcome].filter(Boolean).join(' · ')}
            </div>
          )}
        </div>
      ))}
    </article>
  );
}

export function KbDiscussionChainsPanel({
  ctx,
  selectedChainId,
  ruleId,
  onSelectRule,
  onClearSelectedChain,
}: {
  ctx: StoryContext;
  selectedChainId: string | null;
  ruleId: string;
  onSelectRule: (ruleId: string) => void;
  onClearSelectedChain: () => void;
}) {
  const { basePath } = useKnowledgeShell();
  const [chains, setChains] = useState<Chain[]>([]);
  const [rules, setRules] = useState<{ id: string; name: string }[]>([]);
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [byDate, setByDate] = useState(false);
  const [group, setGroup] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    timelineApi
      .chains(ctx, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setChains(res.data.chains);
        setRules(res.data.rules);
        setMeta(res.meta);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [ctx]);

  const groups = useMemo(
    () => [...new Set(chains.flatMap((c) => (c.groupId ? [c.groupId] : [])))].sort(),
    [chains],
  );

  const filtered = useMemo(
    () =>
      chains.filter(
        (c) =>
          (!group || c.groupId === group) &&
          (!selectedChainId || c.id === selectedChainId) &&
          (!ruleId || c.ruleIds.includes(ruleId)),
      ),
    [chains, group, selectedChainId, ruleId],
  );

  const flatEvents = useMemo(
    () =>
      filtered
        .flatMap((c) => c.entries.map((e) => ({ chain: c, event: e })))
        .sort(
          (a, b) =>
            (b.event.at ?? '').localeCompare(a.event.at ?? '') ||
            a.chain.id.localeCompare(b.chain.id) ||
            a.event.ordinal - b.event.ordinal,
        ),
    [filtered],
  );

  const renderChainMeta = (c: Chain) => (
    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginTop: 4 }}>
      {c.groupId && <span>群 {c.groupId}</span>}
      <Link
        to={`${basePath}/nodes/${encodeURIComponent(c.id)}?kind=discussion`}
        style={{ color: 'var(--kb-accent, #1d4ed8)', textDecoration: 'none' }}
      >
        查看讨论节点 ↗
      </Link>
      {c.lines.map((l) => (
        <Link
          key={l.key}
          to={`${basePath}/storylines/${encodeURIComponent(l.key)}`}
          style={{
            fontSize: 11,
            padding: '1px 7px',
            borderRadius: 999,
            background: 'var(--kb-accent-soft, #eff6ff)',
            color: 'var(--kb-accent, #1d4ed8)',
            textDecoration: 'none',
          }}
        >
          {l.label}
        </Link>
      ))}
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <select
            aria-label="按自动规则筛选时间链"
            value={ruleId}
            onChange={(e) => onSelectRule(e.target.value)}
            style={inputStyle}
          >
            <option value="">全部自动规则</option>
            {rules.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <select
            aria-label="按讨论群筛选"
            value={group}
            onChange={(e) => setGroup(e.target.value)}
            style={inputStyle}
          >
            <option value="">全部讨论群</option>
            {groups.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
          <div style={{ display: 'inline-flex', border: '1px solid var(--kb-line, #d1d5db)', borderRadius: 6, overflow: 'hidden' }}>
            <button
              type="button"
              aria-pressed={!byDate}
              onClick={() => setByDate(false)}
              style={{
                padding: '5px 10px',
                border: 'none',
                cursor: 'pointer',
                fontSize: 12,
                background: !byDate ? 'var(--kb-accent, #2563eb)' : 'var(--kb-surface, #ffffff)',
                color: !byDate ? 'var(--kb-on-accent, #ffffff)' : 'var(--kb-ink-2, #374151)',
                fontWeight: !byDate ? 600 : 400,
              }}
            >
              按讨论查看
            </button>
            <button
              type="button"
              aria-pressed={byDate}
              onClick={() => setByDate(true)}
              style={{
                padding: '5px 10px',
                border: 'none',
                borderLeft: '1px solid var(--kb-line, #d1d5db)',
                cursor: 'pointer',
                fontSize: 12,
                background: byDate ? 'var(--kb-accent, #2563eb)' : 'var(--kb-surface, #ffffff)',
                color: byDate ? 'var(--kb-on-accent, #ffffff)' : 'var(--kb-ink-2, #374151)',
                fontWeight: byDate ? 600 : 400,
              }}
            >
              按日期查看
            </button>
          </div>
          {selectedChainId && (
            <button type="button" style={btnStyle} onClick={onClearSelectedChain}>
              清除讨论定位 ({selectedChainId.slice(0, 8)}…) ×
            </button>
          )}
        </div>
        <ViewMetaBar meta={meta} sourceRefs={['/api/v1/knowledge/timeline/chains']} compact />
      </div>

      {error && <div role="alert" style={{ fontSize: 13, color: 'var(--kb-rose, #b91c1c)' }}>加载失败：{error}</div>}
      {loading && chains.length === 0 && <div style={{ fontSize: 13, color: 'var(--kb-ink-3, #6b7280)' }}>正在加载讨论时间链…</div>}
      {!loading && !error && filtered.length === 0 && (
        <div role="status" style={{ ...cardStyle, textAlign: 'center', color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>
          当前范围暂无讨论时间链。
        </div>
      )}

      {!byDate &&
        filtered.map((c) => (
          <section key={c.id} style={cardStyle}>
            <div style={{ marginBottom: 10 }}>
              <h3 style={{ fontSize: 15, margin: 0, color: 'var(--kb-ink, #111827)' }}>{c.title}</h3>
              {renderChainMeta(c)}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {c.entries.map((entry) => (
                <ChainEventCard key={entry.ordinal} item={entry} />
              ))}
            </div>
          </section>
        ))}

      {byDate && flatEvents.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {flatEvents.map(({ chain, event }) => (
            <section key={`${chain.id}:${event.ordinal}`} style={cardStyle}>
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--kb-ink, #111827)' }}>{chain.title}</div>
                {renderChainMeta(chain)}
              </div>
              <ChainEventCard item={event} />
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------- 自动时间链规则 ---------- */
const DEFAULT_RULE_FIELDS: RuleFields = {
  name: '',
  type: 'group-keyword',
  enabled: true,
  keywords: [],
  groupIds: [],
};

function splitTerms(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

function fieldsOf(rule: Rule): RuleFields {
  return {
    name: rule.name,
    type: rule.type,
    enabled: rule.enabled,
    groupIds: rule.groupIds,
    keywords: rule.keywords,
  };
}

function RuleEditorForm({
  initial,
  groups,
  busy,
  onSave,
  onCancel,
}: {
  initial: RuleFields;
  groups: string[];
  busy: boolean;
  onSave: (fields: RuleFields) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial.name);
  const [type, setType] = useState<RuleFields['type']>(initial.type);
  const [keywords, setKeywords] = useState(initial.keywords.join('，'));
  const [groupIds, setGroupIds] = useState(initial.groupIds.join('，'));

  const fields: RuleFields = {
    name: name.trim(),
    type,
    enabled: initial.enabled,
    keywords: splitTerms(keywords),
    groupIds: type === 'group-keyword' ? splitTerms(groupIds) : [],
  };
  const valid =
    fields.name.length > 0 &&
    fields.keywords.length > 0 &&
    (type === 'cross-group-keyword' || fields.groupIds.length > 0);

  return (
    <div style={{ ...cardStyle, background: 'var(--kb-surface-2, #f9fafb)' }}>
      <h3 style={{ fontSize: 14, margin: '0 0 10px', color: 'var(--kb-ink, #111827)' }}>规则配置</h3>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10, marginBottom: 10 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--kb-ink-2, #4b5563)' }}>
          <span>规则名称</span>
          <input
            aria-label="规则名称"
            value={name}
            maxLength={200}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：风控额度追踪"
            style={inputStyle}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--kb-ink-2, #4b5563)' }}>
          <span>规则类型</span>
          <select
            aria-label="规则类型"
            value={type}
            disabled={busy}
            onChange={(e) => setType(e.target.value as RuleFields['type'])}
            style={inputStyle}
          >
            <option value="group-keyword">指定群 ＋ 关键词</option>
            <option value="cross-group-keyword">跨群关键词</option>
          </select>
        </label>
        {type === 'group-keyword' && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--kb-ink-2, #4b5563)' }}>
            <span>群 ID（多个以逗号分隔）</span>
            <input
              aria-label="群 ID"
              value={groupIds}
              disabled={busy}
              list="kb-timeline-groups"
              onChange={(e) => setGroupIds(e.target.value)}
              placeholder="输入群 ID…"
              style={inputStyle}
            />
            <datalist id="kb-timeline-groups">
              {groups.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </label>
        )}
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--kb-ink-2, #4b5563)' }}>
          <span>关键词（匹配任一，逗号分隔）</span>
          <input
            aria-label="关键词"
            value={keywords}
            disabled={busy}
            onChange={(e) => setKeywords(e.target.value)}
            placeholder="例如：授信，放款，复核"
            style={inputStyle}
          />
        </label>
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" disabled={busy || !valid} onClick={() => onSave(fields)} style={{ ...primaryBtnStyle, opacity: busy || !valid ? 0.55 : 1 }}>
          {busy ? '保存中…' : '保存规则'}
        </button>
        <button type="button" disabled={busy} onClick={onCancel} style={btnStyle}>
          取消
        </button>
      </div>
    </div>
  );
}

export function KbTimelineRulesPanel({
  ctx,
  onOpenChain,
  onOpenRule,
}: {
  ctx: StoryContext;
  onOpenChain: (chainId: string) => void;
  onOpenRule: (ruleId: string) => void;
}) {
  const [listing, setListing] = useState<RuleListing | null>(null);
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [editing, setEditing] = useState<{ id: string; revision: number; fields: RuleFields } | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    setEditing(null);
    setDeletingId(null);
    setError(null);
    setVersion((v) => v + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    timelineApi
      .rules(ctx, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setListing(res.data);
        setMeta(res.meta);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [ctx, version]);

  const runMutation = async (job: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await job();
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13, color: 'var(--kb-ink-2, #4b5563)' }}>
            规则归当前工作区，按所选范围实时统计匹配讨论数。
          </span>
          {listing?.editable ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setDeletingId(null);
                setError(null);
                setEditing({ id: newUuid(), revision: 0, fields: DEFAULT_RULE_FIELDS });
              }}
              style={primaryBtnStyle}
            >
              + 新增规则
            </button>
          ) : (
            listing && <span style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>（当前工作区仅支持查看规则）</span>
          )}
        </div>
        <ViewMetaBar meta={meta} sourceRefs={['/api/v1/knowledge/timeline/rules']} compact />
      </div>

      {editing && listing && (
        <RuleEditorForm
          key={editing.id}
          initial={editing.fields}
          groups={listing.groups}
          busy={busy}
          onCancel={() => setEditing(null)}
          onSave={(fields) =>
            runMutation(() => timelineApi.save(ctx.workspaceId, editing.id, editing.revision, fields))
          }
        />
      )}

      {error && (
        <div role="alert" style={{ padding: '8px 12px', borderRadius: 6, background: 'var(--kb-rose-soft, #fef2f2)', color: 'var(--kb-rose, #b91c1c)', fontSize: 12, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span>{error}</span>
          <button type="button" onClick={reload} style={btnStyle}>
            重新读取
          </button>
        </div>
      )}

      {loading && !listing && <div style={{ fontSize: 13, color: 'var(--kb-ink-3, #6b7280)' }}>正在加载时间链规则…</div>}
      {listing && listing.rules.length === 0 && (
        <div role="status" style={{ ...cardStyle, textAlign: 'center', color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>
          当前工作区暂无自动时间链规则。
        </div>
      )}

      {listing?.rules.map((r) => (
        <section key={r.id} style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <h3 style={{ fontSize: 15, margin: 0, color: 'var(--kb-ink, #111827)' }}>{r.name}</h3>
                <span
                  style={{
                    fontSize: 11,
                    padding: '1px 7px',
                    borderRadius: 999,
                    background: r.enabled ? 'var(--kb-sage-soft, #ecfdf5)' : 'var(--kb-surface-2, #f3f4f6)',
                    color: r.enabled ? 'var(--kb-sage, #047857)' : 'var(--kb-ink-3, #6b7280)',
                  }}
                >
                  {r.enabled ? '已启用' : '已停用'}
                </span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--kb-ink-2, #4b5563)', marginTop: 4 }}>
                {r.type === 'group-keyword' ? `指定群：${r.groupIds.join('、')}` : '跨群'} · 关键词：{r.keywords.join('、')}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {r.enabled && r.matches.some((m) => m.hasTimeline) && (
                <button type="button" onClick={() => onOpenRule(r.id)} style={{ ...btnStyle, color: 'var(--kb-accent, #1d4ed8)' }}>
                  查看匹配时间链
                </button>
              )}
              {listing.editable && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setDeletingId(null);
                      setError(null);
                      setEditing({ id: r.id, revision: r.revision, fields: fieldsOf(r) });
                    }}
                    style={btnStyle}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      runMutation(() =>
                        timelineApi.save(ctx.workspaceId, r.id, r.revision, { ...fieldsOf(r), enabled: !r.enabled }),
                      )
                    }
                    style={btnStyle}
                  >
                    {r.enabled ? '停用' : '启用'}
                  </button>
                  {deletingId === r.id ? (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => runMutation(() => timelineApi.remove(ctx.workspaceId, r.id, r.revision))}
                        style={{ ...btnStyle, background: 'var(--kb-rose-soft, #fef2f2)', color: 'var(--kb-rose, #b91c1c)', borderColor: 'var(--kb-rose-soft, #fecaca)' }}
                      >
                        确认删除
                      </button>
                      <button type="button" onClick={() => setDeletingId(null)} style={btnStyle}>
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setEditing(null);
                        setDeletingId(r.id);
                      }}
                      style={{ ...btnStyle, color: 'var(--kb-rose, #b91c1c)' }}
                    >
                      删除
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          <details style={{ marginTop: 10, fontSize: 12 }}>
            <summary style={{ cursor: 'pointer', color: 'var(--kb-ink-2, #4b5563)' }}>
              匹配讨论（{r.matches.length}）
            </summary>
            {r.matches.length === 0 ? (
              <div style={{ marginTop: 6, color: 'var(--kb-ink-3, #6b7280)' }}>暂无匹配讨论。</div>
            ) : (
              <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                {r.matches.map((m) => (
                  <li key={m.id} style={{ margin: '4px 0' }}>
                    {m.hasTimeline ? (
                      <button
                        type="button"
                        onClick={() => onOpenChain(m.id)}
                        style={{ background: 'none', border: 'none', padding: 0, color: 'var(--kb-accent, #1d4ed8)', cursor: 'pointer', fontSize: 12 }}
                      >
                        {m.title}
                      </button>
                    ) : (
                      <span style={{ color: 'var(--kb-ink-3, #6b7280)' }}>{m.title} · 暂无事件</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </details>
        </section>
      ))}
    </div>
  );
}
