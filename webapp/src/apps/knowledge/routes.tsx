import { lazy } from 'react';
import { Navigate, Route, useLocation } from 'react-router-dom';
import { WorkspaceScreen } from '../../shared/WorkspaceScreen';
import { knowledgeDestination } from './navigation';

const loadKnowledgeShell = () => import('./KnowledgeShell').then(m => ({ default: m.KnowledgeShell }));
const loadKnowledgeOverviewPage = () => import('./KnowledgeOverviewPage').then(m => ({ default: m.KnowledgeOverviewPage }));

export function preloadKnowledgeHome() {
  return Promise.all([loadKnowledgeShell(), loadKnowledgeOverviewPage()]);
}

const KnowledgeShell = lazy(loadKnowledgeShell);
const KnowledgeOverviewPage = lazy(loadKnowledgeOverviewPage);
const GraphTreePage = lazy(() => import('./GraphTreePage').then(m => ({ default: m.GraphTreePage })));
const StorylineWorkspace = lazy(() => import('./StorylineWorkspace').then(m => ({ default: m.StorylineWorkspace })));
const StorylineDetailPage = lazy(() => import('./StorylinesPage').then(m => ({ default: m.StorylineDetailPage })));
const StorylineDeepLinkRedirect = lazy(() => import('./StorylineWorkspace').then(m => ({ default: m.StorylineDeepLinkRedirect })));
const TimelinePage = lazy(() => import('./TimelinePage').then(m => ({ default: m.TimelinePage })));
const PivotMatrixPage = lazy(() => import('./PivotMatrixPage').then(m => ({ default: m.PivotMatrixPage })));
const DocumentsPage = lazy(() => import('./DocumentsPage').then(m => ({ default: m.DocumentsPage })));
const NodeDetailPage = lazy(() => import('./NodeDetailPage').then(m => ({ default: m.NodeDetailPage })));
const RoutesRegistryPage = lazy(() => import('./RoutesRegistryPage').then(m => ({ default: m.RoutesRegistryPage })));
const IngestWorkspace = lazy(() => import('./OperationsWorkspaces').then(m => ({ default: m.IngestWorkspace })));
const RunsWorkspace = lazy(() => import('./OperationsWorkspaces').then(m => ({ default: m.RunsWorkspace })));
const ResearchProductsPage = lazy(() => import('./ResearchProductsPage').then(m => ({ default: m.ResearchProductsPage })));
const QcCardPage = lazy(() => import('./QcCardPage').then(m => ({ default: m.QcCardPage })));

function LegacyKnowledgeRedirect() {
  const { pathname, search, hash } = useLocation();
  return <Navigate to={knowledgeDestination(pathname, search, hash)} replace />;
}

export const knowledgeRoutes = (
  <>
    {/* 知识库独立看板（新版前端，兼容移动端）；旧地址兼容跳转 */}
    <Route path="/kb" element={<WorkspaceScreen><KnowledgeShell /></WorkspaceScreen>}>
      <Route index element={<KnowledgeOverviewPage />} />
      <Route path="graph" element={<GraphTreePage />} />
      <Route path="storylines" element={<StorylineWorkspace />} />
      <Route path="storylines/full/:id" element={<StorylineDetailPage />} />
      <Route path="storylines/:id" element={<StorylineDeepLinkRedirect />} />
      <Route path="timeline" element={<TimelinePage />} />
      <Route path="pivot" element={<PivotMatrixPage />} />
      <Route path="documents" element={<DocumentsPage />} />
      <Route path="nodes/:id" element={<NodeDetailPage />} />
      <Route path="routes" element={<RoutesRegistryPage />} />
      <Route path="ingest" element={<IngestWorkspace />} />
      <Route path="runs" element={<RunsWorkspace />} />
      <Route path="research-products" element={<ResearchProductsPage />} />
      <Route path="matrix" element={<LegacyKnowledgeRedirect />} />
      <Route path="qc" element={<QcCardPage />} />
      {/* 兼容历史地址并保留筛选条件 */}
      <Route path="story-topic-routes" element={<LegacyKnowledgeRedirect />} />
      <Route path="kb-ingest" element={<LegacyKnowledgeRedirect />} />
      <Route path="ingest-board" element={<LegacyKnowledgeRedirect />} />
      <Route path="scheduler-runs" element={<LegacyKnowledgeRedirect />} />
    </Route>
    {/* 旧版 /knowledge/* 前端路由已退役：统一跳转到 /kb，保留路径后缀与查询参数 */}
    <Route path="/knowledge/*" element={<LegacyKnowledgeRedirect />} />
  </>
);
