// webapp/src/apps/knowledge/GraphTreePage.tsx
// App 2 · 知识图谱树 + 生长诊断 + 人工操作（改主体 / 移领域 / 移线）（ADR-006 A3.3）
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useKnowledgeShell } from './KnowledgeShell';
import { useWorkspaceContext } from '../../shared';
import { ViewMetaBar } from '../../shared/ViewMetaBar';
import type { ViewMeta } from '../../shared/viewMeta';
import { graphApi, type GraphContext } from './graphApi';
import {
  buildKnowledgeGraphTree,
  type DiagnosticFlag,
  type GraphLineSummary,
  type GraphTreeSubjectNode,
  type KnowledgeGraphData,
} from './graphModel';
import { GraphTreeView, type ExpandedLineMembersState } from './GraphTreeView';
import { KnowledgeNavBar } from './KnowledgeNavBar';
import { knowledgeApi } from './knowledgeApi';

type ActionModal =
  | { type: 'create_subject'; name: string; domainId: string }
  | { type: 'rename_subject'; subject: GraphTreeSubjectNode; name: string }
  | { type: 'move_domain'; subject: GraphTreeSubjectNode; domainId: string }
  | { type: 'move_line'; line: GraphLineSummary; topicId: string }
  | { type: 'move_line_subject'; line: GraphLineSummary; subjectId: string };

export function GraphTreePage() {
  const { basePath } = useKnowledgeShell();
  const { workspaceId } = useWorkspaceContext();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const activeDiagnostic = (params.get('diag') as DiagnosticFlag | 'all') || 'all';
  const [query, setQuery] = useState(params.get('q') ?? '');

  const [graph, setGraph] = useState<KnowledgeGraphData | null>(null);
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<ActionModal | null>(null);
  const [saving, setSaving] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [expandedMembers, setExpandedMembers] = useState<Record<string, ExpandedLineMembersState>>({});

  const scopeId = params.get('scopeId') || undefined;
  const graphCtx: GraphContext = useMemo(() => ({ workspaceId, scopeId }), [workspaceId, scopeId]);

  const handleToggleLineMembers = useCallback(
    (lineKey: string) => {
      setExpandedMembers((prev) => {
        if (prev[lineKey]) {
          const next = { ...prev };
          delete next[lineKey];
          return next;
        }
        const controller = new AbortController();
        void graphApi
          .members(graphCtx, lineKey, controller.signal)
          .then((res) => {
            setExpandedMembers((cur) =>
              cur[lineKey] ? { ...cur, [lineKey]: { loading: false, members: res.data.members } } : cur,
            );
          })
          .catch((e) => {
            setExpandedMembers((cur) =>
              cur[lineKey] ? { ...cur, [lineKey]: { loading: false, error: e instanceof Error ? e.message : String(e) } } : cur,
            );
          });
        return { ...prev, [lineKey]: { loading: true } };
      });
    },
    [graphCtx],
  );

  const load = useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    knowledgeApi
      .getGraph()
      .then((res) => {
        if (cancelled) return;
        setGraph(res.data);
        setMeta(res.meta);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(String(e?.message ?? e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  useEffect(() => load(), [load]);

  const tree = useMemo(() => {
    if (!graph) return null;
    return buildKnowledgeGraphTree(graph, { diagnostic: activeDiagnostic, query });
  }, [graph, activeDiagnostic, query]);

  const setDiagnostic = (diag: DiagnosticFlag | 'all') => {
    const next = new URLSearchParams(params);
    if (diag === 'all') next.delete('diag');
    else next.set('diag', diag);
    setParams(next, { replace: false });
  };

  const handleConfirmAction = async () => {
    if (!action) return;
    setSaving(true);
    setActionFeedback(null);
    try {
      if (action.type === 'create_subject') {
        const trimmed = action.name.trim();
        if (!trimmed) throw new Error('主体名称不能为空');
        const created = await knowledgeApi.createSubject(trimmed, action.domainId || undefined);
        setActionFeedback(
          created.domain
            ? `已新建主体「${created.name}」，并归入领域「${created.domain.domainName}」。`
            : `已新建主体「${created.name}」（暂未设领域，可稍后用「移领域」调整）。`,
        );
      } else if (action.type === 'rename_subject') {
        const trimmed = action.name.trim();
        if (!trimmed) throw new Error('主体名称不能为空');
        await knowledgeApi.renameSubject(action.subject.id, trimmed);
        setActionFeedback(`已将主体「${action.subject.name}」更名为「${trimmed}」（原名自动保留为别名）。`);
      } else if (action.type === 'move_domain') {
        if (!action.domainId) throw new Error('请选择目标领域');
        await knowledgeApi.moveSubjectDomain(action.subject.id, action.domainId);
        setActionFeedback(`已将主体「${action.subject.name}」迁移到目标领域。`);
      } else if (action.type === 'move_line') {
        await knowledgeApi.assignStorylineTopic(action.line.key, action.topicId || null);
        setActionFeedback(`已手动更新故事线「${action.line.label}」的归属议题（重跑受人工保护）。`);
      } else if (action.type === 'move_line_subject') {
        if (!action.subjectId) throw new Error('请选择目标主体');
        await graphApi.edit(
          graphCtx,
          { kind: 'subject', id: action.line.key, label: action.line.label },
          action.subjectId,
        );
        const targetName = graph?.subjects.find((s) => s.id === action.subjectId)?.name ?? action.subjectId;
        setActionFeedback(`已将故事线「${action.line.label}」迁移至主体「${targetName}」。`);
      }
      setAction(null);
      load();
    } catch (e: any) {
      setActionFeedback(`操作失败：${e?.message ?? String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ padding: '24px 16px', maxWidth: 1320, margin: '0 auto' }}>
      <KnowledgeNavBar />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <div>
          <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>知识图谱</h1>
          <p style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, margin: 0 }}>
            按领域查看故事线与生长状态
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <ViewMetaBar meta={meta} compact quiet />
          <Link to={`${basePath}/pivot`} style={{ fontSize: 13, color: 'var(--kb-accent, #1d4ed8)', textDecoration: 'none' }}>
            透视矩阵 →
          </Link>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <input
          type="search"
          aria-label="搜索图谱节点"
          placeholder="搜索主体或故事线…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', width: 260, fontSize: 13 }}
        />
        {graph && (
          <button
            type="button"
            onClick={() => setAction({ type: 'create_subject', name: '', domainId: '' })}
            style={{
              padding: '6px 12px',
              borderRadius: 6,
              border: '1px dashed var(--kb-line, #d1d5db)',
              background: 'var(--kb-surface, #fff)',
              color: 'var(--kb-ink-2, #374151)',
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            ＋ 新建主体
          </button>
        )}
        {graph && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>
            {graph.lines.length} 条故事线
            {graph.reviewCount > 0 && (
              <span
                style={{
                  fontSize: 11,
                  padding: '1px 6px',
                  borderRadius: 999,
                  background: 'var(--kb-amber-soft, #fffbeb)',
                  color: 'var(--kb-amber, #b45309)',
                  border: '1px solid var(--kb-amber-soft, #fde68a)',
                }}
              >
                待复核 {graph.reviewCount}
              </span>
            )}
          </span>
        )}
      </div>

      {actionFeedback && (
        <div
          role="status"
          style={{
            marginBottom: 12,
            padding: '8px 12px',
            borderRadius: 8,
            background: actionFeedback.startsWith('操作失败') ? 'var(--kb-rose-soft, #fef2f2)' : 'var(--kb-sage-soft, #ecfdf5)',
            color: actionFeedback.startsWith('操作失败') ? 'var(--kb-rose, #b91c1c)' : 'var(--kb-sage, #047857)',
            fontSize: 13,
          }}
        >
          {actionFeedback}
        </div>
      )}

      {error && (
        <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', marginBottom: 12, fontSize: 13 }}>
          加载图谱失败：{error}
        </div>
      )}
      {loading && !graph && <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>加载中…</div>}

      {graph && tree && (
        <GraphTreeView
          graph={graph}
          tree={tree}
          activeDiagnostic={activeDiagnostic}
          onSelectDiagnostic={setDiagnostic}
          filtered={activeDiagnostic !== 'all' || query.trim() !== ''}
          onRenameSubject={(subject) => setAction({ type: 'rename_subject', subject, name: subject.name })}
          onMoveSubjectDomain={(subject, currentDomainId) =>
            setAction({
              type: 'move_domain',
              subject,
              domainId: graph.domains.find((d) => d.id !== currentDomainId)?.id ?? graph.domains[0]?.id ?? '',
            })
          }
          onMoveStoryline={(line) => setAction({ type: 'move_line', line, topicId: line.topicId ?? '' })}
          onMoveStorylineSubject={(line) =>
            setAction({
              type: 'move_line_subject',
              line,
              subjectId: graph.subjects.find((s) => !line.subjectIds.includes(s.id))?.id ?? graph.subjects[0]?.id ?? '',
            })
          }
          onOpenStoryline={(lineKey) => navigate(`${basePath}/storylines/${encodeURIComponent(lineKey)}`)}
          expandedLineMembers={expandedMembers}
          onToggleLineMembers={handleToggleLineMembers}
          onOpenNode={(kind, id) => navigate(`${basePath}/nodes/${encodeURIComponent(id)}?kind=${encodeURIComponent(kind)}`)}
        />
      )}

      {action && graph && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.35)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 50,
            padding: 16,
          }}
        >
          <div style={{ background: 'var(--kb-surface, #fff)', borderRadius: 10, padding: 20, width: '100%', maxWidth: 440, boxShadow: '0 20px 40px rgba(0,0,0,0.18)' }}>
            <h2 style={{ fontSize: 16, margin: '0 0 12px' }}>
              {action.type === 'create_subject'
                ? '新建主体'
                : action.type === 'rename_subject'
                ? `改主体名称：${action.subject.name}`
                : action.type === 'move_domain'
                  ? `移领域：${action.subject.name}`
                  : action.type === 'move_line_subject'
                    ? `移线到主体：${action.line.label}`
                    : `移线归属：${action.line.label}`}
            </h2>

            {action.type === 'create_subject' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <input
                  type="text"
                  autoFocus
                  placeholder="主体名称（如：长租公寓）"
                  value={action.name}
                  onChange={(e) => setAction({ ...action, name: e.target.value })}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', boxSizing: 'border-box' }}
                />
                <select
                  value={action.domainId}
                  onChange={(e) => setAction({ ...action, domainId: e.target.value })}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)' }}
                >
                  <option value="">（暂不设领域，稍后可用「移领域」调整）</option>
                  {graph.domains.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {action.type === 'rename_subject' && (
              <input
                type="text"
                value={action.name}
                onChange={(e) => setAction({ ...action, name: e.target.value })}
                style={{ width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', boxSizing: 'border-box' }}
              />
            )}

            {action.type === 'move_domain' && (
              <select
                value={action.domainId}
                onChange={(e) => setAction({ ...action, domainId: e.target.value })}
                style={{ width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)' }}
              >
                {graph.domains.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            )}

            {action.type === 'move_line' && (
              <select
                value={action.topicId}
                onChange={(e) => setAction({ ...action, topicId: e.target.value })}
                style={{ width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)' }}
              >
                <option value="">（清空议题归属）</option>
                {graph.topics.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            )}

            {action.type === 'move_line_subject' && (
              <select
                value={action.subjectId}
                onChange={(e) => setAction({ ...action, subjectId: e.target.value })}
                style={{ width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)' }}
              >
                {graph.subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button
                type="button"
                disabled={saving}
                onClick={() => setAction(null)}
                style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', background: 'var(--kb-surface, #fff)', cursor: 'pointer' }}
              >
                取消
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={handleConfirmAction}
                style={{ padding: '6px 14px', borderRadius: 6, border: 'none', background: 'var(--kb-accent, #2563eb)', color: 'var(--kb-on-accent, #fff)', cursor: 'pointer', fontWeight: 600 }}
              >
                {saving ? '保存中…' : '确认写入'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
