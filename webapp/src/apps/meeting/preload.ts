// 独立路由预取模块：只包含动态 import()，避免在 Shell 与 routes 之间产生循环依赖。

export const loadMeetingShell = () => import('./MeetingShell').then(m => ({ default: m.MeetingShell }));
export const loadMeetingToday = () => import('./today/MeetingToday').then(m => ({ default: m.MeetingToday }));
export const loadMeetingDetailShell = () => import('../../prototype/meeting/MeetingDetailShell').then(m => ({ default: m.MeetingDetailShell }));
export const loadLibrary = () => import('../../prototype/meeting/Library').then(m => ({ default: m.Library }));
export const loadNewMeeting = () => import('../../prototype/meeting/NewMeeting').then(m => ({ default: m.NewMeeting }));
export const loadLongitudinalView = () => import('../../prototype/meeting/LongitudinalView').then(m => ({ default: m.LongitudinalView }));
export const loadStrategiesPanel = () => import('../../prototype/meeting/StrategiesPanel').then(m => ({ default: m.StrategiesPanel }));
export const loadGenerationCenter = () => import('../../prototype/meeting/GenerationCenter').then(m => ({ default: m.GenerationCenter }));
export const loadAxisPeople = () => import('../../prototype/meeting/AxisPeople').then(m => ({ default: m.AxisPeople }));
export const loadAxisProjects = () => import('../../prototype/meeting/AxisProjects').then(m => ({ default: m.AxisProjects }));
export const loadAxisKnowledge = () => import('../../prototype/meeting/AxisKnowledge').then(m => ({ default: m.AxisKnowledge }));
export const loadAxisMeta = () => import('../../prototype/meeting/AxisMeta').then(m => ({ default: m.AxisMeta }));
export const loadVariantEditorial = () => import('../../prototype/meeting/VariantEditorial').then(m => ({ default: m.VariantEditorial }));
export const loadVariantReview = () => import('../../prototype/meeting/VariantReview').then(m => ({ default: m.VariantReview }));
export const loadSharedMeetingPage = () => import('../../prototype/meeting/SharedMeetingPage').then(m => ({ default: m.SharedMeetingPage }));
export const loadSharedMeetingDetailShell = () => import('../../prototype/meeting/SharedMeetingDetailShell').then(m => ({ default: m.SharedMeetingDetailShell }));
export const loadVariantThreads = () => import('../../prototype/meeting/VariantThreads').then(m => ({ default: m.VariantThreads }));
export const loadEntityMergeReview = () => import('../../prototype/meeting/EntityMergeReview').then(m => ({ default: m.EntityMergeReview }));
export const loadUnresolvedReview = () => import('../../prototype/meeting/UnresolvedReview').then(m => ({ default: m.UnresolvedReview }));
export const loadRelationReview = () => import('../../prototype/meeting/RelationReview').then(m => ({ default: m.RelationReview }));
export const loadSubjectDirectory = () => import('../../prototype/meeting/SubjectDirectory').then(m => ({ default: m.SubjectDirectory }));
export const loadPeopleRoster = () => import('../../prototype/meeting/PeopleRoster').then(m => ({ default: m.PeopleRoster }));
export const loadPeopleDedupeReview = () => import('../../prototype/meeting/PeopleDedupeReview').then(m => ({ default: m.PeopleDedupeReview }));
export const loadPersonDossierPage = () => import('./person/PersonDossierPage').then(m => ({ default: m.PersonDossierPage }));

const prefetched = new Set<string>();

function runOnce(key: string, fn: () => Promise<unknown>) {
  if (prefetched.has(key)) return Promise.resolve();
  prefetched.add(key);
  return fn().catch(() => {
    prefetched.delete(key);
  });
}

export function preloadMeetingHome() {
  return Promise.all([
    runOnce('shell', loadMeetingShell),
    runOnce('today', loadMeetingToday),
  ]);
}

export function preloadMeetingDetailTab(tab: string) {
  if (tab === 'a') return runOnce('detail:a', loadVariantEditorial);
  if (tab === 'b') return runOnce('detail:b', loadVariantThreads);
  if (tab === 'c') return runOnce('detail:c', loadVariantReview);
  return Promise.resolve();
}

export function preloadMeetingPath(to: string) {
  const [rawPath = '', rawQuery = ''] = to.split('?');
  const path = rawPath.replace(/\/+$/, '') || '/';
  if (path === '/meeting' || path === '/meeting/today') {
    return preloadMeetingHome();
  }
  if (path.startsWith('/meeting/shared/')) {
    return Promise.resolve();
  }
  const loaders: Array<[string, () => Promise<unknown>]> = [];
  const add = (key: string, fn: () => Promise<unknown>) => loaders.push([key, fn]);

  if (path === '/meeting/new') {
    add('shell', loadMeetingShell); add('new', loadNewMeeting);
  } else if (path === '/meeting/library') {
    add('shell', loadMeetingShell); add('library', loadLibrary);
  } else if (path === '/meeting/generation-center') {
    add('shell', loadMeetingShell); add('generation-center', loadGenerationCenter);
  } else if (path === '/meeting/longitudinal' || path === '/meeting/scopes') {
    add('shell', loadMeetingShell); add('longitudinal', loadLongitudinalView);
  } else if (path === '/meeting/strategies') {
    add('shell', loadMeetingShell); add('strategies', loadStrategiesPanel);
  } else if (path === '/meeting/axes/people') {
    add('shell', loadMeetingShell); add('axes:people', loadAxisPeople);
  } else if (path === '/meeting/axes/projects') {
    add('shell', loadMeetingShell);
    if (new URLSearchParams(rawQuery).get('tab') === 'assumptions') add('axes:knowledge', loadAxisKnowledge);
    else add('axes:projects', loadAxisProjects);
  } else if (path === '/meeting/axes/knowledge') {
    add('shell', loadMeetingShell); add('axes:knowledge', loadAxisKnowledge);
  } else if (path === '/meeting/axes/meta-legacy' || path === '/meeting/axes/meta') {
    add('shell', loadMeetingShell); add('axes:meta', loadAxisMeta);
  } else if (path === '/meeting/review/merges') {
    add('shell', loadMeetingShell); add('review:merges', loadEntityMergeReview);
  } else if (path === '/meeting/review/unresolved') {
    add('shell', loadMeetingShell); add('review:unresolved', loadUnresolvedReview);
  } else if (path === '/meeting/review/relations' || path === '/meeting/relations/review') {
    add('shell', loadMeetingShell); add('review:relations', loadRelationReview);
  } else if (path === '/meeting/subjects') {
    add('shell', loadMeetingShell); add('subject:directory', loadSubjectDirectory);
  } else if (path === '/meeting/people-roster') {
    add('shell', loadMeetingShell); add('people:roster', loadPeopleRoster);
  } else if (path === '/meeting/review/people-dedupe') {
    add('shell', loadMeetingShell); add('review:dedupe', loadPeopleDedupeReview);
  } else if (path.startsWith('/meeting/people/')) {
    add('shell', loadMeetingShell); add('people:dossier', loadPersonDossierPage);
  } else if (path.startsWith('/meeting/')) {
    add('detail-shell', loadMeetingDetailShell);
    const tail = path.split('/').at(-1);
    if (tail === 'b') add('detail:b', loadVariantThreads);
    else if (tail === 'c') add('detail:c', loadVariantReview);
    else add('detail:a', loadVariantEditorial);
  }

  if (!loaders.length) return Promise.resolve();
  return Promise.all(loaders.map(([key, fn]) => runOnce(key, fn)));
}
