export function boardLink(view: 'meeting' | 'knowledge', params: URLSearchParams, key?: string | null) {
  const q = new URLSearchParams(params);
  if (key) q.set('line', key);
  if (view === 'knowledge' && key && q.get('source') !== 'meeting') {
    q.delete('view');
    q.delete('boardPage');
    q.set('tab', 'execution');
    return '/kb/storylines?' + q;
  }
  q.set('view', 'execution');
  if (view === 'meeting') q.set('tab', 'topics');
  else q.delete('tab');
  return (view === 'meeting' ? '/meeting/scopes' : '/kb/storylines') + '?' + q;
}

/** 导航高亮与实际渲染共用同一个判断。带搜索、来源或指定线的旧链接仍打开目录。 */
export function storylineView(params: URLSearchParams) {
  if (params.has('angle')) return 'angle';
  if (params.get('view') === 'execution') return 'execution';
  if (params.get('view') === 'focus' && !params.get('source') && !params.has('line') && !params.has('q'))
    return 'focus';
  return 'directory';
}

export function storylineSections(params: URLSearchParams) {
  const scopeId = params.get('scopeId');
  const suffix = scopeId ? '?' + new URLSearchParams({ scopeId }) : '';
  return [{ key: 'directory', label: '索引', to: '/kb/storylines' + suffix }];
}

export const graphSections = { discover: '发现', angles: '视角', index: '索引管理' } as const;
export type GraphSection = keyof typeof graphSections;

export function graphSection(p: URLSearchParams): GraphSection {
  // 旧诊断、树搜索、规划与登记链接必须继续进入管理。tab 也用于阅读器详情。
  if (p.has('angle')) return 'angles';
  if (p.has('angles') || p.get('section') === 'angles') return 'angles';
  if (p.get('section') === 'index' || p.has('diag') || p.has('planThread') || p.has('planLine') ||
      ['registry', 'mounts', 'rules'].includes(p.get('tab') ?? '')) return 'index';
  if (p.has('q') && !p.has('lens') && p.get('view') !== 'focus') return 'index';
  return 'discover';
}

export function graphHref(section: GraphSection, scopeId?: string | null) {
  const p = new URLSearchParams();
  if (scopeId) p.set('scopeId', scopeId);
  if (section !== 'discover') p.set('section', section);
  return '/kb/graph' + (p.size ? '?' + p : '');
}

export function discoveryRedirect(params: URLSearchParams) {
  const view = storylineView(params);
  if (view === 'focus') return '/kb/graph?' + params;
  if (view !== 'directory' || params.get('q') || params.get('source')) return;
  if (['reading', 'discovery', 'leads'].includes(params.get('lens') ?? ''))
    return '/kb/graph?' + params;
}
