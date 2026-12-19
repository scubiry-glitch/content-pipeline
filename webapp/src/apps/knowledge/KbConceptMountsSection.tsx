import { describeRouteTerms, type RouteTerms } from './routeTerms';
// webapp/src/apps/knowledge/KbConceptMountsSection.tsx
// /kb 概念与路由增强：三轴父子概念管理、议题 ↔ 三轴挂载、已确认路由规则浏览
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { knowledgeRequest } from './knowledgeApi';
import { boardUrl, type BoardContext } from './OperationsControls';

const AXES = {
  topic: '议题概念',
  people: '人物轴',
  projects: '项目轴',
  knowledge: '知识轴',
} as const;
type AxisKey = keyof typeof AXES;

export interface ConceptCatalogEntry {
  id: string;
  name: string;
  kind: 'topic' | 'axis';
  axis: Exclude<AxisKey, 'topic'> | null;
  parentId: string | null;
}

export interface ConfirmedRoutingRule {
  id: string;
  topicId: string;
  label: string;
  priority: number;
  subjectsAny: string[];
  subjectName?: string;
  bindings?: RouteTerms['bindings'];
  matchAny: string[];
  excludeAny?: string[];
  goal?: string;
}

export interface ConceptCatalogData {
  entries: ConceptCatalogEntry[];
  mounts: { topic_id: string; node_id: string }[];
  rules: ConfirmedRoutingRule[];
}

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

export function useConceptCatalog(ctx: BoardContext, refreshTick = 0) {
  const [data, setData] = useState<ConceptCatalogData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [localTick, setLocalTick] = useState(0);

  const reload = useCallback(() => setLocalTick((v) => v + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    knowledgeRequest<ConceptCatalogData>(boardUrl('concepts', ctx), 'GET', controller.signal)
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
  }, [ctx, refreshTick, localTick]);

  return { data, loading, error, reload };
}

export function KbConceptMountsPanel({
  ctx,
  catalog,
  loading,
  error,
  onMutated,
}: {
  ctx: BoardContext;
  catalog: ConceptCatalogData | null;
  loading: boolean;
  error: string | null;
  onMutated: () => void;
}) {
  const [axis, setAxis] = useState<AxisKey>('topic');
  const [term, setTerm] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [rename, setRename] = useState('');
  const [newName, setNewName] = useState('');
  const [parentId, setParentId] = useState('');
  const [mountNodeId, setMountNodeId] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  const write = (path: string, method: 'POST' | 'PATCH', body: object) =>
    knowledgeRequest(boardUrl('concepts' + path, ctx), method, undefined, body);

  const runSave = async (job: () => Promise<string>) => {
    setBusy(true);
    setStatusMsg(null);
    setStatusError(null);
    try {
      const msg = await job();
      setStatusMsg(msg);
      onMutated();
    } catch (e) {
      setStatusError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const rows = useMemo(
    () => (catalog?.entries ?? []).filter((e) => (e.axis ?? 'topic') === axis),
    [catalog, axis],
  );
  const visible = useMemo(
    () => rows.filter((e) => e.name.toLowerCase().includes(term.trim().toLowerCase())),
    [rows, term],
  );
  const byId = useMemo(() => new Map((catalog?.entries ?? []).map((e) => [e.id, e])), [catalog]);
  const target = visible.find((e) => e.id === selectedId) ?? visible[0] ?? null;

  const attachedIds = useMemo(() => {
    if (!target || !catalog) return [];
    return catalog.mounts.filter((m) => m.topic_id === target.id).map((m) => m.node_id);
  }, [catalog, target]);
  const attachedSet = useMemo(() => new Set(attachedIds), [attachedIds]);

  const mountChoices = useMemo(
    () => (catalog?.entries ?? []).filter((e) => e.kind === 'axis' && !attachedSet.has(e.id)),
    [catalog, attachedSet],
  );
  const nextMountId = mountChoices.find((e) => e.id === mountNodeId)?.id ?? mountChoices[0]?.id ?? '';

  if (loading && !catalog) {
    return <div style={{ fontSize: 13, color: 'var(--kb-ink-3, #6b7280)' }}>正在加载三轴概念与挂载目录…</div>;
  }
  if (error) {
    return (
      <div role="alert" style={{ fontSize: 13, color: 'var(--kb-rose, #b91c1c)' }}>
        加载概念目录失败：{error}
      </div>
    );
  }
  if (!catalog) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* 轴切换 + 搜索 */}
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ display: 'inline-flex', border: '1px solid var(--kb-line, #d1d5db)', borderRadius: 6, overflow: 'hidden', flexWrap: 'wrap' }}>
          {(Object.entries(AXES) as [AxisKey, string][]).map(([key, label], idx) => {
            const active = axis === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setAxis(key);
                  setSelectedId('');
                  setParentId('');
                  setRename('');
                  setTerm('');
                }}
                style={{
                  padding: '6px 12px',
                  border: 'none',
                  borderLeft: idx === 0 ? 'none' : '1px solid var(--kb-line, #d1d5db)',
                  cursor: 'pointer',
                  fontSize: 12,
                  background: active ? 'var(--kb-accent, #2563eb)' : 'var(--kb-surface, #ffffff)',
                  color: active ? 'var(--kb-on-accent, #ffffff)' : 'var(--kb-ink-2, #374151)',
                  fontWeight: active ? 600 : 400,
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
        <input
          type="search"
          aria-label="查找三轴概念"
          placeholder={`在${AXES[axis]}中筛选…`}
          value={term}
          onChange={(e) => {
            setTerm(e.target.value);
            setRename('');
          }}
          style={{ ...inputStyle, width: 200 }}
        />
        <span style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginLeft: 'auto' }}>
          {AXES[axis]}共 {rows.length} 项
        </span>
      </div>

      {statusMsg && (
        <div role="status" style={{ padding: '7px 12px', borderRadius: 6, background: 'var(--kb-sage-soft, #ecfdf5)', color: 'var(--kb-sage, #047857)', fontSize: 12 }}>
          {statusMsg}
        </div>
      )}
      {statusError && (
        <div role="alert" style={{ padding: '7px 12px', borderRadius: 6, background: 'var(--kb-rose-soft, #fef2f2)', color: 'var(--kb-rose, #b91c1c)', fontSize: 12 }}>
          操作失败：{statusError}
        </div>
      )}

      {/* 新增概念（含三轴父节点） */}
      <section style={{ ...cardStyle, background: 'var(--kb-surface-2, #f9fafb)' }}>
        <h3 style={{ fontSize: 14, margin: '0 0 10px', color: 'var(--kb-ink, #111827)' }}>
          在「{AXES[axis]}」下新增节点
        </h3>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = newName.trim();
            if (!trimmed) return;
            void runSave(async () => {
              const added = (await write(
                '',
                'POST',
                axis === 'topic'
                  ? { kind: 'topic', name: trimmed }
                  : { kind: 'axis', axis, name: trimmed, ...(parentId ? { parentId } : {}) },
              )) as { id?: string };
              setNewName('');
              setTerm('');
              if (added?.id) setSelectedId(added.id);
              return `已新增${AXES[axis]}：${trimmed}`;
            });
          }}
          style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
        >
          <input
            type="text"
            required
            maxLength={250}
            aria-label="新概念名称"
            placeholder="输入新概念名称…"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            style={{ ...inputStyle, width: 220 }}
          />
          {axis !== 'topic' && (
            <select aria-label="上级概念" value={parentId} onChange={(e) => setParentId(e.target.value)} style={inputStyle}>
              <option value="">轴根（无上级）</option>
              {rows.map((e) => (
                <option key={e.id} value={e.id}>
                  上级：{e.name}
                </option>
              ))}
            </select>
          )}
          <button type="submit" disabled={busy || !newName.trim()} style={{ ...primaryBtnStyle, opacity: busy || !newName.trim() ? 0.55 : 1 }}>
            新增概念
          </button>
        </form>
      </section>

      {/* 选中概念编辑 + 挂载管理 */}
      <section style={cardStyle}>
        <h3 style={{ fontSize: 14, margin: '0 0 10px', color: 'var(--kb-ink, #111827)' }}>
          编辑与三轴挂载（{visible.length} 项可选）
        </h3>
        {!target ? (
          <div style={{ fontSize: 13, color: 'var(--kb-ink-3, #6b7280)' }}>当前筛选下暂无概念。</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <label style={{ fontSize: 12, color: 'var(--kb-ink-2, #4b5563)' }}>
                选择概念：
                <select
                  value={target.id}
                  onChange={(e) => {
                    setSelectedId(e.target.value);
                    setRename('');
                  }}
                  style={{ ...inputStyle, marginLeft: 6, maxWidth: 320 }}
                >
                  {visible.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.parentId ? `${byId.get(e.parentId)?.name ?? '上级'} / ` : ''}
                      {e.name}
                    </option>
                  ))}
                </select>
              </label>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const next = rename.trim();
                  if (!next) return;
                  void runSave(async () => {
                    await write('/' + encodeURIComponent(target.id), 'PATCH', { name: next });
                    setRename('');
                    return `已将「${target.name}」更名为「${next}」`;
                  });
                }}
                style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}
              >
                <input
                  type="text"
                  maxLength={250}
                  aria-label="更名为"
                  placeholder="输入新名称…"
                  value={rename}
                  onChange={(e) => setRename(e.target.value)}
                  style={{ ...inputStyle, width: 180 }}
                />
                <button type="submit" disabled={busy || !rename.trim()} style={btnStyle}>
                  保存名称
                </button>
              </form>
            </div>

            {axis === 'topic' && (
              <div style={{ paddingTop: 10, borderTop: '1px solid var(--kb-line-soft, #f3f4f6)' }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--kb-ink, #111827)', marginBottom: 8 }}>
                  「{target.name}」已挂载的三轴节点（{attachedIds.length}）
                </div>
                {attachedIds.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginBottom: 10 }}>
                    尚未挂载到人物、项目或知识轴。
                  </div>
                ) : (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
                    {attachedIds.map((nid) => {
                      const node = byId.get(nid);
                      const axisLabel = node?.axis ? `${AXES[node.axis]} / ` : '';
                      return (
                        <span
                          key={nid}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            fontSize: 12,
                            padding: '3px 9px',
                            borderRadius: 999,
                            background: 'var(--kb-accent-soft, #eff6ff)',
                            color: 'var(--kb-accent, #1d4ed8)',
                          }}
                        >
                          <span>{axisLabel}{node?.name ?? nid}</span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void runSave(async () => {
                                await write('/' + encodeURIComponent(target.id) + '/mounts', 'PATCH', {
                                  nodeId: nid,
                                  active: false,
                                });
                                return `已解除挂载：${node?.name ?? nid}`;
                              })
                            }
                            style={{
                              background: 'none',
                              border: 'none',
                              padding: 0,
                              color: 'var(--kb-rose, #b91c1c)',
                              cursor: 'pointer',
                              fontSize: 12,
                              fontWeight: 700,
                            }}
                            title="移出挂载"
                          >
                            ×
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}

                {nextMountId ? (
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <label style={{ fontSize: 12, color: 'var(--kb-ink-2, #4b5563)' }}>
                      挂载到三轴节点：
                      <select
                        value={nextMountId}
                        onChange={(e) => setMountNodeId(e.target.value)}
                        style={{ ...inputStyle, marginLeft: 6, maxWidth: 300 }}
                      >
                        {mountChoices.map((e) => (
                          <option key={e.id} value={e.id}>
                            {e.axis ? AXES[e.axis] : '三轴'} / {e.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runSave(async () => {
                          await write('/' + encodeURIComponent(target.id) + '/mounts', 'PATCH', {
                            nodeId: nextMountId,
                            active: true,
                          });
                          return `已挂载至「${byId.get(nextMountId)?.name ?? nextMountId}」`;
                        })
                      }
                      style={primaryBtnStyle}
                    >
                      确认挂载
                    </button>
                  </div>
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>暂无更多可挂载的三轴节点。</div>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

export function KbConfirmedRoutingRulesPanel({
  rules,
  loading,
  error,
}: {
  rules: ConfirmedRoutingRule[];
  loading: boolean;
  error: string | null;
}) {
  const [filter, setFilter] = useState('');
  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return rules;
    return rules.filter(
      (r) =>
        r.label.toLowerCase().includes(q) ||
        r.subjectName?.toLowerCase().includes(q) ||
        r.bindings?.some(b => b.term.toLowerCase().includes(q)) ||
        r.subjectsAny.some((s) => s.toLowerCase().includes(q)) ||
        (r.matchAny ?? []).some((m) => m.toLowerCase().includes(q)),
    );
  }, [rules, filter]);

  if (loading && rules.length === 0) {
    return <div style={{ fontSize: 13, color: 'var(--kb-ink-3, #6b7280)' }}>正在加载已确认路由规则…</div>;
  }
  if (error) {
    return <div role="alert" style={{ fontSize: 13, color: 'var(--kb-rose, #b91c1c)' }}>加载路由规则失败：{error}</div>;
  }

  return (
    <section style={cardStyle}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <h2 style={{ fontSize: 15, margin: 0, color: 'var(--kb-ink, #111827)' }}>
          已确认路由规则（{visible.length} / {rules.length}）
        </h2>
        <input
          type="search"
          aria-label="筛选路由规则"
          placeholder="筛选规则名、主体或匹配词…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          style={{ ...inputStyle, width: 220 }}
        />
      </div>
      {visible.length === 0 ? (
        <div style={{ fontSize: 13, color: 'var(--kb-ink-3, #6b7280)' }}>当前条件下暂无已确认路由规则。</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {visible.map((r) => (
            <details
              key={r.id}
              style={{
                padding: '9px 12px',
                borderRadius: 8,
                background: 'var(--kb-surface-2, #f9fafb)',
                border: '1px solid var(--kb-line-soft, #f3f4f6)',
              }}
            >
              <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600, color: 'var(--kb-ink, #111827)' }}>
                {r.label}
                {r.subjectsAny.length > 0 && (
                  <span style={{ marginLeft: 8, fontWeight: 400, fontSize: 12, color: 'var(--kb-ink-2, #4b5563)' }}>
                    · {r.subjectName ?? r.subjectsAny.join('、')}
                  </span>
                )}
                <span
                  style={{
                    marginLeft: 8,
                    fontSize: 11,
                    fontWeight: 500,
                    padding: '1px 6px',
                    borderRadius: 999,
                    background: 'var(--kb-accent-soft, #eff6ff)',
                    color: 'var(--kb-accent, #1d4ed8)',
                  }}
                >
                  优先级 {r.priority}
                </span>
              </summary>
              <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--kb-ink-2, #4b5563)' }}>
                {r.bindings && <div>{describeRouteTerms(r)}</div>}
                <div>
                  <strong>匹配词：</strong>
                  {(r.matchAny ?? []).length > 0 ? r.matchAny.join('、') : '无'}
                </div>
                {r.excludeAny && r.excludeAny.length > 0 && (
                  <div style={{ color: 'var(--kb-rose, #b91c1c)' }}>
                    <strong>排除词：</strong>
                    {r.excludeAny.join('、')}
                  </div>
                )}
                {r.goal && (
                  <div>
                    <strong>目标：</strong>
                    {r.goal}
                  </div>
                )}
              </div>
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
