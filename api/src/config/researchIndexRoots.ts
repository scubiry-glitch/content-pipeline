/** RESEARCH_INDEX_ROOTS：本地研究索引的文档语料根目录，冒号分隔，支持 ~ 前缀。
 *  未设置返回 null（调用方用默认 ~/feishu-workspace）；设为空串返回 []（显式关闭）。 */
export function resolveResearchIndexRoots(env: NodeJS.ProcessEnv = process.env): string[] | null {
  const raw = env.RESEARCH_INDEX_ROOTS;
  if (raw === undefined) return null;
  return raw.split(':').filter((p) => p.trim() !== '');
}
