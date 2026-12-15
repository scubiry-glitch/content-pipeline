// 独立路由预取模块：只包含动态 import()，避免在 Shell 与 routes 之间产生循环依赖。

export const loadKnowledgeShell = () => import('./KnowledgeShell').then(m => ({ default: m.KnowledgeShell }));
export const loadKnowledgeOverviewPage = () => import('./KnowledgeOverviewPage').then(m => ({ default: m.KnowledgeOverviewPage }));
export const loadGraphTreePage = () => import('./GraphTreePage').then(m => ({ default: m.GraphTreePage }));
export const loadStorylineWorkspace = () => import('./StorylineWorkspace').then(m => ({ default: m.StorylineWorkspace }));
export const loadStorylineDetailPage = () => import('./StorylinesPage').then(m => ({ default: m.StorylineDetailPage }));
export const loadStorylineDeepLinkRedirect = () => import('./StorylineWorkspace').then(m => ({ default: m.StorylineDeepLinkRedirect }));
export const loadTimelinePage = () => import('./TimelinePage').then(m => ({ default: m.TimelinePage }));
export const loadPivotMatrixPage = () => import('./PivotMatrixPage').then(m => ({ default: m.PivotMatrixPage }));
export const loadDocumentsPage = () => import('./DocumentsPage').then(m => ({ default: m.DocumentsPage }));
export const loadNodeDetailPage = () => import('./NodeDetailPage').then(m => ({ default: m.NodeDetailPage }));
export const loadRoutesRegistryPage = () => import('./RoutesRegistryPage').then(m => ({ default: m.RoutesRegistryPage }));
export const loadIngestWorkspace = () => import('./OperationsWorkspaces').then(m => ({ default: m.IngestWorkspace }));
export const loadRunsWorkspace = () => import('./OperationsWorkspaces').then(m => ({ default: m.RunsWorkspace }));
export const loadResearchProductsPage = () => import('./ResearchProductsPage').then(m => ({ default: m.ResearchProductsPage }));
export const loadQcCardPage = () => import('./QcCardPage').then(m => ({ default: m.QcCardPage }));

const prefetched = new Set<string>();

function runOnce(key: string, fn: () => Promise<unknown>) {
  if (prefetched.has(key)) return Promise.resolve();
  prefetched.add(key);
  return fn().catch(() => {
    prefetched.delete(key);
  });
}

export function preloadKnowledgeHome() {
  return Promise.all([
    runOnce('shell', loadKnowledgeShell),
    runOnce('overview', loadKnowledgeOverviewPage),
  ]);
}

export function preloadKnowledgePath(to: string) {
  const path = to.split('?')[0].replace(/^\/knowledge(?=\/|$)/, '/kb').replace(/\/+$/, '') || '/kb';
  if (path === '/kb') return preloadKnowledgeHome();

  const loaders: Array<[string, () => Promise<unknown>]> = [['shell', loadKnowledgeShell]];
  const add = (key: string, fn: () => Promise<unknown>) => loaders.push([key, fn]);

  if (path === '/kb/graph') add('graph', loadGraphTreePage);
  else if (path === '/kb/storylines') add('storylines', loadStorylineWorkspace);
  else if (path.startsWith('/kb/storylines/full/')) add('storyline:full', loadStorylineDetailPage);
  else if (path.startsWith('/kb/storylines/')) add('storylines', loadStorylineWorkspace);
  else if (path === '/kb/timeline') add('timeline', loadTimelinePage);
  else if (path === '/kb/pivot' || path === '/kb/matrix') add('pivot', loadPivotMatrixPage);
  else if (path === '/kb/documents') add('documents', loadDocumentsPage);
  else if (path.startsWith('/kb/nodes/')) add('node', loadNodeDetailPage);
  else if (path === '/kb/routes' || path === '/kb/story-topic-routes') add('routes', loadRoutesRegistryPage);
  else if (path === '/kb/ingest' || path === '/kb/kb-ingest' || path === '/kb/ingest-board') add('ingest', loadIngestWorkspace);
  else if (path === '/kb/runs' || path === '/kb/scheduler-runs') add('runs', loadRunsWorkspace);
  else if (path === '/kb/research-products') add('research-products', loadResearchProductsPage);
  else if (path === '/kb/qc') add('qc', loadQcCardPage);
  else return Promise.resolve();

  return Promise.all(loaders.map(([key, fn]) => runOnce(key, fn)));
}
