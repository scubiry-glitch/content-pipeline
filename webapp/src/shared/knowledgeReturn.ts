/** 只允许返回已登记的知识库页面。 */
const labels = new Map([
  ['/kb', '知识总览'],
  ['/kb/documents', '文档节点'],
  ['/kb/storylines', '故事线'],
  ['/kb/graph', '知识图谱'],
  ['/kb/timeline', '时间轴'],
  ['/kb/pivot', '透视矩阵'],
  ['/kb/matrix', '能力 × 项目'],
  ['/kb/qc', '质检'],
  ['/kb/ingest', '入库进度'],
  ['/kb/runs', '运行状况'],
  ['/kb/research-products', '研究产品'],
]);

function destination(to: string | null) {
  if (!to) return null;
  const path = to.split(/[?#]/, 1)[0];
  let label = labels.get(path);
  if (/^\/kb\/storylines\/full\/[^/\\]+$/.test(path)) label = '故事线管理';
  if (/^\/kb\/nodes\/[^/\\]+$/.test(path)) label = '证据详情';
  if (!label) return null;
  // 排除包括编码后路径段在内的 ".." 等非规范地址。
  try {
    if (new URL(to, 'https://localhost').pathname !== path) return null;
  } catch {
    return null;
  }
  return { to, label };
}

export function knowledgeReturn(params: URLSearchParams) {
  return destination(params.get('returnTo'));
}

export function withKnowledgeReturn(target: string, from: string) {
  if (!destination(from)) return target;
  const url = new URL(target, 'https://localhost');
  url.searchParams.set('returnTo', from);
  return url.pathname + url.search + url.hash;
}
