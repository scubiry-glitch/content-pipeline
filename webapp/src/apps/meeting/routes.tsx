import { lazy, Suspense } from 'react';
import { Navigate, Route, useLocation } from 'react-router-dom';
import { PageLoading, WorkspaceScreen } from '../../shared/WorkspaceScreen';
import { WorkspaceMeetingLink } from './WorkspaceMeetingLink';

const loadMeetingShell = () => import('./MeetingShell').then(m => ({ default: m.MeetingShell }));
const loadMeetingToday = () => import('./today/MeetingToday').then(m => ({ default: m.MeetingToday }));

export function preloadMeetingHome() {
  return Promise.all([loadMeetingShell(), loadMeetingToday()]);
}

const MeetingShell = lazy(loadMeetingShell);
const MeetingDetailShell = lazy(() => import('../../prototype/meeting/MeetingDetailShell').then(m => ({ default: m.MeetingDetailShell })));
const MeetingToday = lazy(loadMeetingToday);
const Library = lazy(() => import('../../prototype/meeting/Library').then(m => ({ default: m.Library })));
const NewMeeting = lazy(() => import('../../prototype/meeting/NewMeeting').then(m => ({ default: m.NewMeeting })));
const LongitudinalView = lazy(() => import('../../prototype/meeting/LongitudinalView').then(m => ({ default: m.LongitudinalView })));
const StrategiesPanel = lazy(() => import('../../prototype/meeting/StrategiesPanel').then(m => ({ default: m.StrategiesPanel })));
const GenerationCenter = lazy(() => import('../../prototype/meeting/GenerationCenter').then(m => ({ default: m.GenerationCenter })));
const AxisPeople = lazy(() => import('../../prototype/meeting/AxisPeople').then(m => ({ default: m.AxisPeople })));
const AxisProjects = lazy(() => import('../../prototype/meeting/AxisProjects').then(m => ({ default: m.AxisProjects })));
const AxisKnowledge = lazy(() => import('../../prototype/meeting/AxisKnowledge').then(m => ({ default: m.AxisKnowledge })));
const AxisMeta = lazy(() => import('../../prototype/meeting/AxisMeta').then(m => ({ default: m.AxisMeta })));
const VariantEditorial = lazy(() => import('../../prototype/meeting/VariantEditorial').then(m => ({ default: m.VariantEditorial })));
const VariantReview = lazy(() => import('../../prototype/meeting/VariantReview').then(m => ({ default: m.VariantReview })));
const SharedMeetingPage = lazy(() => import('../../prototype/meeting/SharedMeetingPage').then(m => ({ default: m.SharedMeetingPage })));
const SharedMeetingDetailShell = lazy(() => import('../../prototype/meeting/SharedMeetingDetailShell').then(m => ({ default: m.SharedMeetingDetailShell })));
const VariantThreads = lazy(() => import('../../prototype/meeting/VariantThreads').then(m => ({ default: m.VariantThreads })));
const EntityMergeReview = lazy(() => import('../../prototype/meeting/EntityMergeReview').then(m => ({ default: m.EntityMergeReview })));
const UnresolvedReview = lazy(() => import('../../prototype/meeting/UnresolvedReview').then(m => ({ default: m.UnresolvedReview })));
const RelationReview = lazy(() => import('../../prototype/meeting/RelationReview').then(m => ({ default: m.RelationReview })));
const PeopleRoster = lazy(() => import('../../prototype/meeting/PeopleRoster').then(m => ({ default: m.PeopleRoster })));
const PeopleDedupeReview = lazy(() => import('../../prototype/meeting/PeopleDedupeReview').then(m => ({ default: m.PeopleDedupeReview })));
const PersonDossierPage = lazy(() => import('./person/PersonDossierPage').then(m => ({ default: m.PersonDossierPage })));

function ProjectAxisRoute() {
  const { search, hash } = useLocation();
  if (new URLSearchParams(search).get('tab') === 'assumptions') {
    return <Navigate replace to={{ pathname: '/meeting/axes/knowledge', search, hash }} />;
  }
  return <AxisProjects />;
}

function MeetingDetailIndex() {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: 'a', search, hash }} replace />;
}

function LegacyMetaRedirect() {
  const { search, hash } = useLocation();
  const next = new URLSearchParams(search);
  next.set('tab', 'drift');
  next.set('from', 'meta');
  return <Navigate to={'/meeting/longitudinal?' + next + hash} replace />;
}

function LegacyRelationRedirect() {
  const { search, hash } = useLocation();
  return <Navigate to={'/meeting/review/relations' + search + hash} replace />;
}

export const publicMeetingRoutes = (
  <>
    {/* 分享链接公开视图 —— 无需登录，凭 share_token 访问会议摘要 */}
    <Route path="/meeting/shared/:token" element={<Suspense fallback={<PageLoading />}><SharedMeetingPage /></Suspense>} />
    {/* 分享链接详情视图 —— 与内部 A/B/C 相同内容，隐藏返回库/分享/Mock 开关 */}
    <Route path="/meeting/shared/:token/detail" element={<Suspense fallback={<PageLoading />}><SharedMeetingDetailShell /></Suspense>}>
      <Route index element={<MeetingDetailIndex />} />
      <Route path="a" element={<VariantEditorial />} />
      <Route path="b" element={<VariantThreads />} />
      <Route path="c" element={<Navigate to="../b" relative="path" replace />} />
    </Route>
  </>
);

export const meetingRoutes = (
  <>
    {/* 会议工作区 */}
    <Route path="/meeting" element={<WorkspaceScreen><MeetingShell /></WorkspaceScreen>}>
      <Route index element={<Navigate to="today" replace />} />
      <Route path="today" element={<MeetingToday />} />
      <Route path="new" element={<NewMeeting />} />
      <Route path="library" element={<Library />} />
      <Route path="generation-center" element={<GenerationCenter />} />
      <Route path="longitudinal" element={<LongitudinalView />} />
      <Route path="scopes" element={<LongitudinalView />} />
      <Route path="strategies" element={<StrategiesPanel />} />
      <Route path="axes/people" element={<AxisPeople />} />
      <Route path="axes/projects" element={<ProjectAxisRoute />} />
      <Route path="axes/knowledge" element={<AxisKnowledge />} />
      <Route path="axes/meta" element={<LegacyMetaRedirect />} />
      <Route path="review/merges" element={<EntityMergeReview />} />
      <Route path="review/unresolved" element={<UnresolvedReview />} />
      <Route path="review/relations" element={<RelationReview />} />
      <Route path="relations/review" element={<LegacyRelationRedirect />} />
      <Route path="people-roster" element={<PeopleRoster />} />
      <Route path="people/:id" element={<PersonDossierPage />} />
      <Route path="review/people-dedupe" element={<PeopleDedupeReview />} />
      <Route path="axes/meta-legacy" element={<AxisMeta />} />
    </Route>
    {/* 会议详情 A/B/C —— 独立 shell，顶栏 + tab，不显示主导航侧栏 */}
    <Route path="/meeting/open/:id" element={<WorkspaceMeetingLink />} />
    <Route path="/meeting/:id" element={<WorkspaceScreen><MeetingDetailShell /></WorkspaceScreen>}>
      <Route index element={<MeetingDetailIndex />} />
      <Route path="a" element={<VariantEditorial />} />
      <Route path="b" element={<VariantThreads />} />
      <Route path="c" element={<VariantReview />} />
    </Route>
  </>
);
