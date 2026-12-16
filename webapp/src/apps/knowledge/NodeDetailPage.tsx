import { knowledgeReturn } from '../../shared/knowledgeReturn';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useKnowledgeShell } from './KnowledgeShell';
import { useWorkspaceContext, WorkspaceAccessNotice, extractHttpStatus } from '../../shared';
import { ContentSkeleton } from '../../shared/LoadingFrame';
import { ViewMetaBar } from '../../shared/ViewMetaBar';
import { MomentDeck } from '../../shared/moments/MomentDeck';
import type { ViewMeta } from '../../shared/viewMeta';
import { KbDiscussionDeepDive, KbNodeEvidenceSection } from './KbNodeEvidencePanel';
import { knowledgeApi } from './knowledgeApi';
import { KnowledgeNavBar } from './KnowledgeNavBar';
import { type BoardContext } from './OperationsControls';
import { NodeDetailView, type KnowledgeNodeItem } from './KnowledgeOpsViews';
import type { KnowledgeSourceKind } from './pivotModel';
import { isSourceKind } from './sourceKinds';

const pageStyle = { padding: '24px 16px', maxWidth: 1320, margin: '0 auto' } as const;

export function NodeDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { workspaceId } = useWorkspaceContext();
  return <NodeDetailContent key={`${workspaceId ?? ''}/${id ?? ''}`} />;
}

function NodeDetailContent() {
  const { basePath } = useKnowledgeShell();
  const { id } = useParams<{ id: string }>();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { workspaceId } = useWorkspaceContext();
  const back = knowledgeReturn(params);
  const rawKind = params.get('kind');
  const kind: KnowledgeSourceKind = isSourceKind(rawKind) ? rawKind : 'document';
  const scopeId = params.get('scopeId') || undefined;
  const boardCtx: BoardContext = useMemo(() => ({ workspaceId, scopeId }), [workspaceId, scopeId]);

  const [revision, setRevision] = useState(0);
  const [node, setNode] = useState<KnowledgeNodeItem | null>(null);
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);

  const loadNode = useCallback(() => {
    if (!id) return;
    setNode(null);
    setMeta(null);
    let cancelled = false;
    setLoading(true);
    setError(null);
    setErrorStatus(null);
    knowledgeApi
      .getNodeDetail(id, kind, scopeId)
      .then((res) => {
        if (cancelled) return;
        setNode(res.data);
        setMeta(res.meta);
      })
      .catch((e) => {
        if (!cancelled) {
          setError(String(e?.message ?? e));
          setErrorStatus(extractHttpStatus(e));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, id, kind, scopeId]);

  useEffect(() => loadNode(), [loadNode, revision]);

  const handleTogglePin = async (nextPinned: boolean) => {
    if (!node) return;
    try {
      await knowledgeApi.setDocumentPin(node.id, nextPinned);
      setNode({ ...node, pinned: nextPinned });
    } catch (e: any) {
      setError(String(e?.message ?? e));
    }
  };

  const [deleting, setDeleting] = useState(false);
  const handleDelete = async () => {
    if (!node || deleting) return;
    if (!window.confirm(`删除文档节点「${node.title}」？\n删除后它不再出现在知识库的节点、故事线和时间线中，相关原始记录仍保留在系统里。`)) return;
    setDeleting(true);
    try {
      await knowledgeApi.deleteDocument(node.id);
      navigate(`${basePath}/documents`);
    } catch (e: any) {
      setError(String(e?.message ?? e));
      setDeleting(false);
    }
  };

  return (
    <div style={pageStyle}>
      <KnowledgeNavBar />
      <div style={{ marginBottom: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <Link to={back?.to ?? (kind === 'document' ? `${basePath}/documents` : `${basePath}/storylines`)} style={{ fontSize: 13, color: 'var(--kb-ink-2, #4b5563)', textDecoration: 'none' }}>
          ← 返回{back?.label ?? (kind === 'document' ? '文档节点' : '故事线')}
        </Link>
        <ViewMetaBar meta={meta} sourceRefs={['/api/v1/knowledge/nodes/:id', '/api/v1/knowledge/nodes/:id/evidence']} compact />
      </div>

      {error && !node && (
        <WorkspaceAccessNotice
          kind="knowledge_node"
          sourceKind={kind}
          resourceId={id}
          resourceLabel="知识节点"
          httpStatus={errorStatus}
          fallbackError={error}
          backTo={back?.to ?? (kind === 'document' ? `${basePath}/documents` : `${basePath}/storylines`)}
          backLabel={back?.label ?? (kind === 'document' ? '文档节点' : '故事线')}
          onRetry={() => setRevision((n) => n + 1)}
        />
      )}
      {error && node && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', fontSize: 13, marginBottom: 10 }}>{error} <button type="button" onClick={() => setRevision(n => n + 1)}>重试</button></div>}
      {loading && !node && <ContentSkeleton variant="detail" label="正在读取节点详情…" showBar />}
      <div className={node ? 'mf-fade-in' : undefined} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {node && (
          <NodeDetailView
            node={node}
            onTogglePin={node.kind === 'document' ? handleTogglePin : undefined}
            onDelete={node.kind === 'document' && node.id === id ? handleDelete : undefined}
            deleting={deleting}
            onOpenStoryline={(lineKey) => navigate(`${basePath}/storylines/${encodeURIComponent(lineKey)}${scopeId ? "?scopeId=" + encodeURIComponent(scopeId) : ""}`)}
          />
        )}
        {id && kind === 'document' && node?.kind === 'document' && node.id === id && (
          <MomentDeck sourceType="document" sourceId={id} />
        )}
        {id && node && (
          <KbNodeEvidenceSection
            ctx={boardCtx}
            nodeId={id}
            kind={kind}
            onMembershipChanged={() => setRevision(n => n + 1)}
          />
        )}
        {id && node && kind === 'discussion' && (
          <KbDiscussionDeepDive ctx={boardCtx} id={id} />
        )}
      </div>
    </div>
  );
}
