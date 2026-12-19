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
  const active = storylineView(params);
  const directory = new URLSearchParams(active === 'angle' ? undefined : params);
  if (active === 'angle' && params.get('scopeId')) directory.set('scopeId', params.get('scopeId')!);
  for (const key of ['view', 'boardPage', 'thread']) directory.delete(key);
  const focus = new URLSearchParams({ view: 'focus' });
  for (const key of ['scopeId', 'lens', 'basis']) {
    const value = params.get(key);
    if (value) focus.set(key, value);
  }
  const base = '/kb/storylines';
  return [
    { key: 'directory', label: '故事线目录', to: directory.size ? base + '?' + directory : base },
    { key: 'focus', label: '跨会重点', to: base + '?' + (active === 'focus' ? params : focus) },
  ];
}
