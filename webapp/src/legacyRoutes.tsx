import { lazy } from 'react';
import { Navigate, Outlet, Route } from 'react-router-dom';
import { useAuth } from './contexts/AuthContext';
import { TasksProvider } from './contexts/TasksContext';
import { NotificationProvider } from './contexts/NotificationContext';
import { ActivityProvider } from './contexts/ActivityContext';
import { AdminGuard } from './components/AdminGuard';

const Layout = lazy(() => import('./components/Layout').then(m => ({ default: m.Layout })));
const WorkspaceList = lazy(() => import('./pages/settings/WorkspaceList').then(m => ({ default: m.WorkspaceList })));
const WorkspaceDetail = lazy(() => import('./pages/settings/WorkspaceDetail').then(m => ({ default: m.WorkspaceDetail })));
const PortalHome = lazy(() => import('./pages/portal/PortalHome').then(m => ({ default: m.PortalHome })));
const Dashboard = lazy(() => import('./pages/Dashboard').then(m => ({ default: m.Dashboard })));
const QualityDashboard = lazy(() => import('./pages/QualityDashboard').then(m => ({ default: m.QualityDashboard })));
const Tasks = lazy(() => import('./pages/Tasks').then(m => ({ default: m.Tasks })));
const TaskDetailLayout = lazy(() => import('./pages/TaskDetailLayout').then(m => ({ default: m.TaskDetailLayout })));
const OverviewTab = lazy(() => import('./pages/task-detail/OverviewTab').then(m => ({ default: m.OverviewTab })));
const PlanningTab = lazy(() => import('./pages/task-detail/PlanningTab').then(m => ({ default: m.PlanningTab })));
const ResearchTab = lazy(() => import('./pages/task-detail/ResearchTab').then(m => ({ default: m.ResearchTab })));
const WritingTab = lazy(() => import('./pages/task-detail/WritingTab').then(m => ({ default: m.WritingTab })));
const ReviewsTab = lazy(() => import('./pages/task-detail/ReviewsTab').then(m => ({ default: m.ReviewsTab })));
const QualityTab = lazy(() => import('./pages/task-detail/QualityTab').then(m => ({ default: m.QualityTab })));
const PortalTab = lazy(() => import('./pages/task-detail/PortalTab').then(m => ({ default: m.PortalTab })));
const AssetsLayout = lazy(() => import('./pages/AssetsLayout').then(m => ({ default: m.AssetsLayout })));
const Assets = lazy(() => import('./pages/Assets').then(m => ({ default: m.Assets })));
const AssetDetail = lazy(() => import('./pages/AssetDetail').then(m => ({ default: m.AssetDetail })));
const PopularAssets = lazy(() => import('./pages/PopularAssets').then(m => ({ default: m.PopularAssets })));
const Reports = lazy(() => import('./pages/Reports').then(m => ({ default: m.Reports })));
const ExpertLibrary = lazy(() => import('./pages/ExpertLibrary').then(m => ({ default: m.ExpertLibrary })));
const ReportDetail = lazy(() => import('./pages/ReportDetail').then(m => ({ default: m.ReportDetail })));
const ReportCompare = lazy(() => import('./pages/ReportCompare').then(m => ({ default: m.ReportCompare })));
const HotTopics = lazy(() => import('./pages/HotTopics').then(m => ({ default: m.HotTopics })));
const HotTopicDetail = lazy(() => import('./pages/HotTopicDetail').then(m => ({ default: m.HotTopicDetail })));
const HotTopicInsights = lazy(() => import('./pages/HotTopicInsights').then(m => ({ default: m.HotTopicInsights })));
const ExpertChat = lazy(() => import('./pages/ExpertChat').then(m => ({ default: m.ExpertChat })));
const ExpertLibraryPanorama = lazy(() => import('./pages/ExpertLibraryPanorama').then(m => ({ default: m.ExpertLibraryPanorama })));
const ExpertAdmin = lazy(() => import('./pages/ExpertAdmin').then(m => ({ default: m.ExpertAdmin })));
const ExpertComparison = lazy(() => import('./pages/ExpertComparison').then(m => ({ default: m.ExpertComparison })));
const ExpertNetwork = lazy(() => import('./pages/ExpertNetwork').then(m => ({ default: m.ExpertNetwork })));
const ExpertKnowledgeGraph = lazy(() => import('./pages/ExpertKnowledgeGraph').then(m => ({ default: m.ExpertKnowledgeGraph })));
const ExpertScheduling = lazy(() => import('./pages/ExpertScheduling').then(m => ({ default: m.ExpertScheduling })));
const ExpertDebate = lazy(() => import('./pages/ExpertDebate').then(m => ({ default: m.ExpertDebate })));
const ExpertDebateDetail = lazy(() => import('./pages/ExpertDebateDetail').then(m => ({ default: m.ExpertDebateDetail })));
const MentalModels = lazy(() => import('./pages/MentalModels').then(m => ({ default: m.MentalModels })));
const ContentLibrary = lazy(() => import('./pages/ContentLibrary').then(m => ({ default: m.ContentLibrary })));
const ContentLibraryFacts = lazy(() => import('./pages/ContentLibraryFacts').then(m => ({ default: m.ContentLibraryFacts })));
const ContentLibraryEntities = lazy(() => import('./pages/ContentLibraryEntities').then(m => ({ default: m.ContentLibraryEntities })));
const ContentLibraryContradictions = lazy(() => import('./pages/ContentLibraryContradictions').then(m => ({ default: m.ContentLibraryContradictions })));
const ContentLibrarySynthesis = lazy(() => import('./pages/ContentLibrarySynthesis').then(m => ({ default: m.ContentLibrarySynthesis })));
const ContentLibraryConsensus = lazy(() => import('./pages/ContentLibraryConsensus').then(m => ({ default: m.ContentLibraryConsensus })));
const ContentLibraryBeliefs = lazy(() => import('./pages/ContentLibraryBeliefs').then(m => ({ default: m.ContentLibraryBeliefs })));
const ContentLibraryCrossDomain = lazy(() => import('./pages/ContentLibraryCrossDomain').then(m => ({ default: m.ContentLibraryCrossDomain })));
const ContentLibraryTopics = lazy(() => import('./pages/ContentLibraryTopics').then(m => ({ default: m.ContentLibraryTopics })));
const ContentLibraryTrends = lazy(() => import('./pages/ContentLibraryTrends').then(m => ({ default: m.ContentLibraryTrends })));
const ContentLibraryDelta = lazy(() => import('./pages/ContentLibraryDelta').then(m => ({ default: m.ContentLibraryDelta })));
const ContentLibraryFreshness = lazy(() => import('./pages/ContentLibraryFreshness').then(m => ({ default: m.ContentLibraryFreshness })));
const ContentLibraryCards = lazy(() => import('./pages/ContentLibraryCards').then(m => ({ default: m.ContentLibraryCards })));
const ContentLibraryWiki = lazy(() => import('./pages/ContentLibraryWiki').then(m => ({ default: m.ContentLibraryWiki })));
const ContentLibraryBatchOps = lazy(() => import('./pages/ContentLibraryBatchOps').then(m => ({ default: m.ContentLibraryBatchOps })));
const ContentLibraryPipeline = lazy(() => import('./pages/ContentLibraryPipeline').then(m => ({ default: m.ContentLibraryPipeline })));
const ContentLibraryMaterials = lazy(() => import('./pages/ContentLibraryMaterials').then(m => ({ default: m.ContentLibraryMaterials })));
const SentimentAnalysisPage = lazy(() => import('./pages/SentimentAnalysis').then(m => ({ default: m.SentimentAnalysisPage })));
const Compliance = lazy(() => import('./pages/Compliance').then(m => ({ default: m.Compliance })));
const Orchestrator = lazy(() => import('./pages/Orchestrator').then(m => ({ default: m.Orchestrator })));
const Stage3Editor = lazy(() => import('./pages/Stage3Editor').then(m => ({ default: m.Stage3Editor })));
const RSSSources = lazy(() => import('./pages/RSSSources').then(m => ({ default: m.RSSSources })));
const MeetingNoteSources = lazy(() => import('./pages/MeetingNoteSources').then(m => ({ default: m.MeetingNoteSources })));
const RSSItems = lazy(() => import('./pages/RSSItems').then(m => ({ default: m.RSSItems })));
const RSSAssets = lazy(() => import('./pages/RSSAssets').then(m => ({ default: m.RSSAssets })));
const AITaskRecommendations = lazy(() => import('./pages/AITaskRecommendations').then(m => ({ default: m.AITaskRecommendations })));
const Bindings = lazy(() => import('./pages/Bindings').then(m => ({ default: m.Bindings })));
const HiddenTasks = lazy(() => import('./pages/HiddenTasks').then(m => ({ default: m.HiddenTasks })));
const RecycleBin = lazy(() => import('./pages/RecycleBin').then(m => ({ default: m.RecycleBin })));
const Settings = lazy(() => import('./pages/Settings').then(m => ({ default: m.Settings })));
const Notifications = lazy(() => import('./pages/Notifications').then(m => ({ default: m.Notifications })));
const AdminTaxonomy = lazy(() => import('./pages/AdminTaxonomy').then(m => ({ default: m.AdminTaxonomy })));
const AdminUsers = lazy(() => import('./pages/admin/AdminUsers').then(m => ({ default: m.AdminUsers })));
const AdminAudit = lazy(() => import('./pages/admin/AdminAudit').then(m => ({ default: m.AdminAudit })));

// 只有门户、仪表盘和任务列表消费任务集合。切换身份时也丢弃上一份 SWR 视图。
export function TaskListRoute() {
  const { user, currentWorkspace } = useAuth();
  const cacheKey = JSON.stringify(['tasks/list', user?.id, currentWorkspace?.id]);
  return <TasksProvider key={cacheKey} cacheKey={cacheKey}><Outlet /></TasksProvider>;
}

export const legacyRoutes = (
  <>
    <Route element={<TaskListRoute />}>
      {/* 原 Atelier 门户首页移至 /v2；默认主页是 App.tsx 里的整合工作台 */}
      <Route path="/v2" element={<PortalHome />} />
    </Route>
    <Route path="/settings" element={<Settings />} />
    <Route element={<NotificationProvider><ActivityProvider><Layout /></ActivityProvider></NotificationProvider>}>
      <Route element={<TaskListRoute />}>
        <Route path="dashboard" element={<Dashboard />} />
        <Route path="tasks" element={<Tasks />} />
      </Route>
      <Route path="settings/workspaces" element={<WorkspaceList />} />
      <Route path="settings/workspaces/:id" element={<WorkspaceDetail />} />
      <Route path="tasks/:id" element={<TaskDetailLayout />}>
        <Route index element={<Navigate to="overview" replace />} />
        <Route path="overview" element={<OverviewTab />} />
        <Route path="planning" element={<PlanningTab />} />
        <Route path="research" element={<ResearchTab />} />
        <Route path="writing" element={<WritingTab />} />
        <Route path="reviews" element={<ReviewsTab />} />
        <Route path="quality" element={<QualityTab />} />
        <Route path="portal" element={<PortalTab />} />
      </Route>
      <Route path="tasks/:id/edit" element={<Stage3Editor />} />
      {/* 内容资产模块 - 嵌套路由 */}
      <Route path="assets" element={<AssetsLayout />}>
        <Route index element={<Assets />} />
        <Route path="reports" element={<Reports />} />
        <Route path="reports/:id" element={<ReportDetail />} />
        <Route path="reports/compare" element={<ReportCompare />} />
        <Route path="popular" element={<PopularAssets />} />
        <Route path="rss" element={<RSSAssets />} />
        <Route path="bindings" element={<Bindings />} />
        <Route path=":id" element={<AssetDetail />} />
      </Route>
      {/* 旧路由重定向 */}
      <Route path="reports" element={<Navigate to="/assets/reports" replace />} />
      <Route path="reports/:id" element={<Navigate to="/assets/reports/:id" replace />} />
      <Route path="reports/compare" element={<Navigate to="/assets/reports/compare" replace />} />
      <Route path="expert-library" element={<ExpertLibrary />} />
      <Route path="expert-panorama" element={<ExpertLibraryPanorama />} />
      <Route path="hot-topics" element={<HotTopics />} />
      <Route path="hot-topics/insights" element={<HotTopicInsights />} />
      <Route path="hot-topics/insights/:topicId" element={<HotTopicInsights />} />
      <Route path="hot-topics/:id" element={<HotTopicDetail />} />
      <Route path="expert-chat" element={<ExpertChat />} />
      <Route path="expert-admin/:expertId" element={<ExpertAdmin />} />
      <Route path="expert-comparison" element={<ExpertComparison />} />
      <Route path="expert-network" element={<ExpertNetwork />} />
      <Route path="expert-knowledge-graph" element={<ExpertKnowledgeGraph />} />
      <Route path="expert-scheduling" element={<ExpertScheduling />} />
      <Route path="expert-debate" element={<ExpertDebate />} />
      <Route path="expert-debate/:id" element={<ExpertDebateDetail />} />
      <Route path="mental-models" element={<MentalModels />} />
      {/* 内容库模块 (v7.0) — 嵌套路由，保证 /content-library/* 子路径稳定匹配 Outlet */}
      <Route path="content-library" element={<Outlet />}>
        <Route index element={<ContentLibrary />} />
        <Route path="facts" element={<ContentLibraryFacts />} />
        <Route path="entities" element={<ContentLibraryEntities />} />
        <Route path="contradictions" element={<ContentLibraryContradictions />} />
        <Route path="synthesis" element={<ContentLibrarySynthesis />} />
        <Route path="consensus" element={<ContentLibraryConsensus />} />
        <Route path="beliefs" element={<ContentLibraryBeliefs />} />
        <Route path="cross-domain" element={<ContentLibraryCrossDomain />} />
        <Route path="topics" element={<ContentLibraryTopics />} />
        <Route path="trends" element={<ContentLibraryTrends />} />
        <Route path="delta" element={<ContentLibraryDelta />} />
        <Route path="freshness" element={<ContentLibraryFreshness />} />
        <Route path="cards" element={<ContentLibraryCards />} />
        <Route path="wiki" element={<ContentLibraryWiki />} />
        <Route path="batch-ops" element={<ContentLibraryBatchOps />} />
        <Route path="pipeline" element={<ContentLibraryPipeline />} />
        <Route path="materials" element={<ContentLibraryMaterials />} />
      </Route>

      <Route path="sentiment" element={<SentimentAnalysisPage />} />
      <Route path="compliance" element={<Compliance />} />
      <Route path="orchestrator" element={<Orchestrator />} />
      <Route path="rss-sources" element={<RSSSources />} />
      <Route path="meeting-note-sources" element={<MeetingNoteSources />} />
      <Route path="rss-items" element={<RSSItems />} />
      <Route path="archive/hidden" element={<HiddenTasks />} />
      <Route path="archive/recycle-bin" element={<RecycleBin />} />
      <Route path="quality-dashboard" element={<QualityDashboard />} />
      <Route path="notifications" element={<Notifications />} />
      <Route path="ai-task-recommendations" element={<AITaskRecommendations />} />
      <Route path="admin/taxonomy" element={<AdminTaxonomy />} />
      <Route path="admin" element={<AdminGuard />}>
        <Route path="users" element={<AdminUsers />} />
        <Route path="audit" element={<AdminAudit />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Route>
  </>
);
