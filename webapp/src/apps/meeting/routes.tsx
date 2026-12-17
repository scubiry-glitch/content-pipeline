import { lazy, Suspense } from 'react';
import { Navigate, Route, useLocation } from 'react-router-dom';
import { PageLoading, WorkspaceScreen } from '../../shared/WorkspaceScreen';
import { WorkspaceMeetingLink } from './WorkspaceMeetingLink';
import {
  loadAxisKnowledge,
  loadAxisMeta,
  loadAxisPeople,
  loadAxisProjects,
  loadEntityMergeReview,
  loadGenerationCenter,
  loadLibrary,
  loadLongitudinalView,
  loadMeetingDetailShell,
  loadMeetingShell,
  loadMeetingToday,
  loadNewMeeting,
  loadPeopleDedupeReview,
  loadPeopleRoster,
  loadSubjectDirectory,
  loadPersonDossierPage,
  loadRelationReview,
  loadSharedMeetingDetailShell,
  loadSharedMeetingPage,
  loadStrategiesPanel,
  loadUnresolvedReview,
  loadVariantEditorial,
  loadVariantReview,
  loadVariantThreads,
} from './preload';

export { preloadMeetingHome } from './preload';

const MeetingShell = lazy(loadMeetingShell);
const MeetingDetailShell = lazy(loadMeetingDetailShell);
const MeetingToday = lazy(loadMeetingToday);
const Library = lazy(loadLibrary);
const NewMeeting = lazy(loadNewMeeting);
const LongitudinalView = lazy(loadLongitudinalView);
const StrategiesPanel = lazy(loadStrategiesPanel);
const GenerationCenter = lazy(loadGenerationCenter);
const AxisPeople = lazy(loadAxisPeople);
const AxisProjects = lazy(loadAxisProjects);
const AxisKnowledge = lazy(loadAxisKnowledge);
const AxisMeta = lazy(loadAxisMeta);
const VariantEditorial = lazy(loadVariantEditorial);
const VariantReview = lazy(loadVariantReview);
const SharedMeetingPage = lazy(loadSharedMeetingPage);
const SharedMeetingDetailShell = lazy(loadSharedMeetingDetailShell);
const VariantThreads = lazy(loadVariantThreads);
const EntityMergeReview = lazy(loadEntityMergeReview);
const UnresolvedReview = lazy(loadUnresolvedReview);
const RelationReview = lazy(loadRelationReview);
const SubjectDirectory = lazy(loadSubjectDirectory);
const PeopleRoster = lazy(loadPeopleRoster);
const PeopleDedupeReview = lazy(loadPeopleDedupeReview);
const PersonDossierPage = lazy(loadPersonDossierPage);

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
      <Route path="subjects" element={<SubjectDirectory />} />
      <Route path="people-roster" element={<PeopleRoster />} />
      <Route path="people/:id" element={<PersonDossierPage />} />
      <Route path="review/people-dedupe" element={<PeopleDedupeReview />} />
      <Route path="axes/meta-legacy" element={<AxisMeta />} />
    </Route>
    {/* 会议详情 A/B/C —— 独立 shell，顶栏 + tab，不显示主导航侧栏 */}
    <Route path="/meeting/open/:id" element={<WorkspaceMeetingLink />} />
    <Route path="/meeting/:id" element={<WorkspaceScreen resetOnId><MeetingDetailShell /></WorkspaceScreen>}>
      <Route index element={<MeetingDetailIndex />} />
      <Route path="a" element={<VariantEditorial />} />
      <Route path="b" element={<VariantThreads />} />
      <Route path="c" element={<VariantReview />} />
    </Route>
  </>
);
