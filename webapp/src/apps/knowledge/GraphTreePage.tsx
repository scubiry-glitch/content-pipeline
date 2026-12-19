import {IndexPlanner} from './IndexPlanner';
import { withKnowledgeReturn } from '../../shared/knowledgeReturn';
// webapp/src/apps/knowledge/GraphTreePage.tsx
// App 2 · 知识图谱树 + 生长诊断 + 人工操作（改主体 / 移领域 / 移线）（ADR-006 A3.3）
import {RoutesRegistryPage} from './RoutesRegistryPage';
import { GraphSuggestions } from './AngleTabs';
import { graphSection } from './storylineNavigation';
import { StorylineWorkspace } from './StorylineWorkspace';
import {angleApi} from './angleApi';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useKnowledgeShell } from './KnowledgeShell';
import { useWorkspaceContext } from '../../shared';
import { ContentSkeleton } from '../../shared/LoadingFrame';
import { useViewCache } from '../../shared/viewCache';
import { useIsMobile } from '../../shared/useIsMobile';
import { useGraphMembers } from './useGraphMembers';
import { ViewMetaBar } from '../../shared/ViewMetaBar';
import type { ViewMeta } from '../../shared/viewMeta';
import { graphApi, type GraphContext } from './graphApi';
import {
  buildKnowledgeGraphTree,
  DIAGNOSTIC_LIST,
  type DiagnosticFlag,
  type GraphLineSummary,
  type GraphTreeSubjectNode,
  type KnowledgeGraphData,
} from './graphModel';
import { GraphTreeView } from './GraphTreeView';
import { KnowledgeNavBar } from './KnowledgeNavBar';
import { knowledgeApi } from './knowledgeApi';

type ActionModal =
  | { type: 'create_subject'; name: string; domainId: string }
  | { type: 'rename_subject'; subject: GraphTreeSubjectNode; name: string }
  | { type: 'move_domain'; subject: GraphTreeSubjectNode; domainId: string }
  | { type: 'move_line'; line: GraphLineSummary; topicId: string }
  | { type: 'move_line_subject'; line: GraphLineSummary; subjectId: string };

export function GraphTreePage() {
  const { workspaceId, loading } = useWorkspaceContext();
  const [params] = useSearchParams();
  const scopeId = params.get('scopeId') || undefined;
  const context = useMemo(() => ({ workspaceId, scopeId }), [workspaceId, scopeId]);
  if (!workspaceId) return <p role="status">{loading ? '工作区加载中…' : '请选择工作区。'}</p>;
  // 切换工作区或项目时，同名故事线也不得沿用旧成员、编辑弹窗或保存反馈。
  const section = graphSection(params);
  const key = JSON.stringify(context);
  if (section === 'discover' || params.has('angle')) return <StorylineWorkspace key={key} />;
  if (section === 'angles') return <GraphAngles key={key} context={context} />;
  if (['registry', 'mounts', 'rules'].includes(params.get('tab') ?? '')) return <RoutesRegistryPage key={key} />;
  return <GraphWorkspace key={key} graphCtx={context} />;
}

function GraphAngles({ context }: { context: GraphContext }) {
  const [seed, setSeed] = useState<{ id: string }>();
  const [revision, reload] = useState(0);
  const cache = useViewCache();
  return <>
    <GraphSuggestions key={revision} ctx={context} open onCombine={id => setSeed({ id })} />
    {seed && <IndexPlanner ctx={context} seed={seed} refresh={() => {
      cache?.invalidate('kb:');
      reload(r => r + 1);
    }} />}
  </>;
}

function GraphWorkspace({ graphCtx }: { graphCtx: GraphContext }) {
  const { basePath } = useKnowledgeShell();
  const { scopeId } = graphCtx;
  const narrow = useIsMobile(860);
  const [editing, setEditing] = useState(false);
  const showEditActions = !narrow || editing;
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const activeDiagnostic = DIAGNOSTIC_LIST.find(d => d.key === params.get('diag'))?.key ?? 'all';
  const query = params.get('q') ?? '';
  const setQuery = (value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set('q', value);
    else { next.delete('q'); next.set('section', 'index'); }
    setParams(next, { replace: true });
  };

  const viewCache = useViewCache();
  const cacheKey = `kb:graph:${scopeId ?? ''}`;
  const initialHit = viewCache?.get<{ data: KnowledgeGraphData; meta: ViewMeta | null }>(cacheKey)?.data;

  const [graph, setGraph] = useState<KnowledgeGraphData | null>(() => initialHit?.data ?? null);
  const [meta, setMeta] = useState<ViewMeta | null>(() => initialHit?.meta ?? null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision(value => value + 1);
  const [action, setAction] = useState<ActionModal | null>(null);
  const [seed,seedPlan]=useState<{id:string; kind?:'line'}>();
  const thread = params.get('planThread');
  const lineKey = params.get('planLine');
  useEffect(() => {
    if (lineKey) seedPlan({id: lineKey, kind: 'line'});
    else if (thread && /^line:[a-f0-9]{64}$/.test(thread)) seedPlan({id:thread});
  }, [thread, lineKey]);
  const [saving, setSaving] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const members = useGraphMembers(graphCtx, revision);

  const dismiss = () => {
    if (saving) return;
    setSaveError(null);
    setAction(null);
  };

  useEffect(() => {
    let cancelled = false;
    const hit = revision === 0 ? viewCache?.get<{ data: KnowledgeGraphData; meta: ViewMeta | null }>(cacheKey)?.data : undefined;
    if (hit) {
      setGraph(hit.data);
      setMeta(hit.meta);
      setFailed(false);
    } else {
      setGraph(null);
      setMeta(null);
      setFailed(false);
    }
    knowledgeApi.getGraph({ scopeId }).then(
      res => {
        if (cancelled) return;
        viewCache?.set(cacheKey, { data: res.data, meta: res.meta });
        setGraph(res.data);
        setMeta(res.meta);
      },
      () => { if (!cancelled && !hit) setFailed(true); },
    );
    return () => { cancelled = true; };
  }, [scopeId, revision, viewCache, cacheKey]);

  const tree = useMemo(() => {
    if (!graph) return null;
    return buildKnowledgeGraphTree(graph, { diagnostic: activeDiagnostic, query });
  }, [graph, activeDiagnostic, query]);

  const setDiagnostic = (diag: DiagnosticFlag | 'all') => {
    const next = new URLSearchParams(params);
    if (diag === 'all') {
      next.delete('diag');
      next.set('section', 'index');
    }
    else next.set('diag', diag);
    setParams(next, { replace: false });
  };

  const handleConfirmAction = async () => {
    if (!action || saving) return;
    if ('name' in action && !action.name.trim()) return setSaveError('主体名称不能为空');
    if (action.type === 'move_domain' && !action.domainId) return setSaveError('请选择目标领域');
    if (action.type === 'move_line_subject' && !action.subjectId) return setSaveError('请选择目标主体');
    setSaveError(null);
    setSaving(true);
    setActionFeedback(null);
    try {
      if (action.type === 'create_subject') {
        const trimmed = action.name.trim();
        const created = await knowledgeApi.createSubject(trimmed, action.domainId || undefined);
        setActionFeedback(
          created.domain
            ? `已新建主体「${created.name}」，并归入领域「${created.domain.domainName}」。`
            : `已新建主体「${created.name}」（暂未设领域，可稍后用「移领域」调整）。`,
        );
      } else if (action.type === 'rename_subject') {
        const trimmed = action.name.trim();
        await knowledgeApi.renameSubject(action.subject.id, trimmed);
        setActionFeedback(`已将主体「${action.subject.name}」更名为「${trimmed}」（原名自动保留为别名）。`);
      } else if (action.type === 'move_domain') {
        await knowledgeApi.moveSubjectDomain(action.subject.id, action.domainId);
        setActionFeedback(`已将主体「${action.subject.name}」迁移到目标领域。`);
      } else if (action.type === 'move_line') {
        await knowledgeApi.assignStorylineTopic(action.line.key, action.topicId || null);
        setActionFeedback(`已手动更新故事线「${action.line.label}」的归属议题（重跑受人工保护）。`);
      } else if (action.type === 'move_line_subject') {
        await graphApi.edit(
          graphCtx,
          { kind: 'subject', id: action.line.key, label: action.line.label },
          action.subjectId,
        );
        const targetName = graph?.subjects.find((s) => s.id === action.subjectId)?.name ?? action.subjectId;
        setActionFeedback(`已将故事线「${action.line.label}」迁移至主体「${targetName}」。`);
      }
      setAction(null);
      viewCache?.invalidate('kb:');
      reload();
    } catch {
      setSaveError('保存失败，请核对内容后重试。');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="kb-graph-page">
      <KnowledgeNavBar />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <div>
          <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>索引管理</h1>
          <p style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, margin: 0 }}>
            按领域整理共享目录，查看故事线与生长状态
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {meta && <ViewMetaBar meta={meta} compact quiet />}
          <Link to={'/kb/graph?tab=registry'+(scopeId?'&scopeId='+encodeURIComponent(scopeId):'')}>图谱管理</Link>
          <Link to="/meeting/subjects">主体履历</Link>
          <Link to={'/kb/routes?tab=rules'+(scopeId?'&scopeId='+encodeURIComponent(scopeId):'')}>归属与生长</Link>
          <Link to={`${basePath}/pivot`} style={{ fontSize: 13, color: 'var(--kb-accent, #1d4ed8)', textDecoration: 'none' }}>
            透视矩阵 →
          </Link>
        </div>
      </div>

      <IndexPlanner ctx={graphCtx} seed={seed} refresh={()=>{viewCache?.invalidate('kb:');reload()}}/>
      <div className="kb-graph-tools">
        {tree&&<span>{tree.totalLines} 条线 · {tree.domains.reduce((n,d)=>n+d.subjects.reduce((v,s)=>v+s.lines.length,0),0)} 处挂载</span>}
        <input
          type="search"
          aria-label="搜索图谱节点"
          placeholder="搜索主体或故事线…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {graph && narrow && (
          <button type="button" aria-expanded={editing} onClick={() => setEditing(value => !value)}>
            {editing ? '完成编辑' : '编辑图谱'}
          </button>
        )}
        {graph && showEditActions && (
          <button type="button" onClick={() => setAction({ type: 'create_subject', name: '', domainId: '' })}>
            新建主体
          </button>
        )}
        {!!graph?.reviewCount && <span className="kb-pill kb-pill-amber">{graph.reviewCount} 份来源待复核</span>}
      </div>

      {actionFeedback && (
        <div
          role="status"
          style={{
            marginBottom: 12,
            padding: '8px 12px',
            borderRadius: 8,
            background: 'var(--kb-sage-soft, #ecfdf5)',
            color: 'var(--kb-sage, #047857)',
            fontSize: 13,
          }}
        >
          {actionFeedback}
        </div>
      )}

      {failed && (
        <div role="alert" className="kb-graph-warning">
          图谱加载失败。<button type="button" onClick={reload}>重试</button>
        </div>
      )}
      {!failed && !graph && <ContentSkeleton variant="list" rows={6} label="正在加载图谱…" showBar />}

      {graph && tree && (
        <div className="mf-fade-in">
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
            onIndex={async(line,indexed)=>{
              if(saving||!window.confirm('将「'+line.label+'」'+(indexed?'加入':'移出')+'当前范围的共享索引？不会修改证据、目标或自动生长。'))return;
              setSaving(true);
              try{
                await angleApi(graphCtx).index(line.key,indexed);
                viewCache?.invalidate('kb:');reload();setActionFeedback(indexed?'已加入共享索引。':'已退出共享索引，可随时重新加入。');
              }catch{setActionFeedback('索引调整失败，请检查权限并刷新。')}finally{setSaving(false)}
            }}
            onMoveStoryline={(line) => setAction({ type: 'move_line', line, topicId: line.topicId ?? '' })}
            onMoveStorylineSubject={(line) =>
              setAction({
                type: 'move_line_subject',
              line,
              subjectId: graph.subjects.find((s) => !line.subjectIds.includes(s.id))?.id ?? graph.subjects[0]?.id ?? '',
            })
          }
          onOpenStoryline={(lineKey) => navigate(`${basePath}/storylines/${encodeURIComponent(lineKey)}${scopeId ? "?scopeId=" + encodeURIComponent(scopeId) : ""}`)}
          compact={narrow}
          showEditActions={showEditActions}
          expandedLineMembers={members.expanded}
          onToggleLineMembers={members.toggle}
          onRetryLineMembers={members.retry}
          onOpenNode={(kind, id) => navigate(withKnowledgeReturn(`${basePath}/nodes/${encodeURIComponent(id)}?kind=${encodeURIComponent(kind)}${scopeId ? '&scopeId=' + encodeURIComponent(scopeId) : ''}`, location.pathname + location.search))}
        />
        </div>
      )}

      {action && graph && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="kb-graph-edit-title"
          onKeyDown={event => { if (event.key === 'Escape') dismiss(); }}
          onChange={() => setSaveError(null)}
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
          <div className="kb-graph-dialog">
            <h2 id="kb-graph-edit-title" style={{ fontSize: 16, margin: '0 0 12px' }}>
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
                  type="text" aria-label="主体名称"
                  autoFocus
                  placeholder="主体名称（如：长租公寓）"
                  value={action.name}
                  onChange={(e) => setAction({ ...action, name: e.target.value })}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', boxSizing: 'border-box' }}
                />
                <select
                  aria-label="主体领域"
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
                type="text" aria-label="主体名称" autoFocus
                value={action.name}
                onChange={(e) => setAction({ ...action, name: e.target.value })}
                style={{ width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', boxSizing: 'border-box' }}
              />
            )}

            {action.type === 'move_domain' && (
              <select
                aria-label="目标领域"
                autoFocus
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
                aria-label="目标议题"
                autoFocus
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
                aria-label="目标主体"
                autoFocus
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

            {saveError && <p role="alert" className="kb-graph-warning">{saveError}</p>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button
                type="button"
                disabled={saving}
                onClick={dismiss}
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
