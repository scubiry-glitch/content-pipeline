import { lazy } from 'react';
import { Navigate, Route, useLocation } from 'react-router-dom';
import { WorkspaceScreen } from '../../shared/WorkspaceScreen';
import { knowledgeDestination } from './navigation';
import {
  loadDocumentsPage,
  loadGraphTreePage,
  loadIngestWorkspace,
  loadKnowledgeOverviewPage,
  loadKnowledgeShell,
  loadNodeDetailPage,
  loadPivotMatrixPage,
  loadQcCardPage,
  loadResearchProductsPage,
  loadRoutesRegistryPage,
  loadRunsWorkspace,
  loadStorylineDeepLinkRedirect,
  loadStorylineDetailPage,
  loadStorylineWorkspace,
  loadTimelinePage,
} from './preload';

export { preloadKnowledgeHome } from './preload';

const KnowledgeShell = lazy(loadKnowledgeShell);
const KnowledgeOverviewPage = lazy(loadKnowledgeOverviewPage);
const GraphTreePage = lazy(loadGraphTreePage);
const StorylineWorkspace = lazy(loadStorylineWorkspace);
const StorylineDetailPage = lazy(loadStorylineDetailPage);
const StorylineDeepLinkRedirect = lazy(loadStorylineDeepLinkRedirect);
const TimelinePage = lazy(loadTimelinePage);
const PivotMatrixPage = lazy(loadPivotMatrixPage);
const DocumentsPage = lazy(loadDocumentsPage);
const NodeDetailPage = lazy(loadNodeDetailPage);
const RoutesRegistryPage = lazy(loadRoutesRegistryPage);
const IngestWorkspace = lazy(loadIngestWorkspace);
const RunsWorkspace = lazy(loadRunsWorkspace);
const ResearchProductsPage = lazy(loadResearchProductsPage);
const QcCardPage = lazy(loadQcCardPage);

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
