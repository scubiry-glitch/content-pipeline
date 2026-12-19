export const knowledgeNav = [
  { to: '/kb', label: '总览' },
  { to: '/kb/storylines', label: '故事线' },
  { to: '/kb/documents', label: '文档' },
  { to: '/kb/graph', label: '图谱' },
  { to: '/kb/pivot', label: '分析' },
  { to: '/kb/research-products', label: '研究产品' },
];
export const knowledgeAdmin = [
  { to: '/kb/ingest', label: '入库' },
  { to: '/kb/runs', label: '运行' },
  { to: '/kb/qc', label: '质检' },
];

export function knowledgeSection(path: string) {
  const canonical = path.replace(/\/$/, '');
  if (canonical === '/kb/routes') return knowledgeNav[3];
  if (canonical === '/kb/timeline' || canonical === '/kb/matrix') return knowledgeNav[4];
  if (canonical.startsWith('/kb/storylines/')) return knowledgeNav[1];
  if (canonical.startsWith('/kb/nodes/')) return knowledgeNav[2];
  return [...knowledgeNav, ...knowledgeAdmin].find(it => it.to === canonical);
}

const aliases = new Map([
  ['/kb/matrix', '/kb/pivot?preset=capability-matrix&view=custom'],
  ['/kb/story-topic-routes', '/kb/routes?tab=mounts'],
  ['/kb/ingest-board', '/kb/ingest?section=details'],
  ['/kb/kb-ingest', '/kb/ingest?section=details'],
  ['/kb/scheduler-runs', '/kb/runs?section=schedule'],
]);

export function knowledgeDestination(path: string, search: string, hash: string) {
  const canonical = path.replace(/^\/knowledge(?=\/|$)/, '/kb').replace(/\/$/, '');
  const alias = aliases.get(canonical);
  if (!alias) return canonical + search + hash;
  const [target, defaults] = alias.split('?');
  const params = new URLSearchParams(search);
  new URLSearchParams(defaults).forEach((value, key) => params.set(key, value));
  return target + '?' + params.toString() + hash;
}
