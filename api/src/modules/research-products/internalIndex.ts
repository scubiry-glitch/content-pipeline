// 本地组织记忆索引：关键词 → 命中数（借鉴 vm46 研究漏斗 INDEX 的 keyword_counts 与
// T8 零命中判定：INDEX 0 属新机制须声明，虚报内部密度被代码复核淘汰）。
// 语料两路：① 库内 assets（按工作区隔离，限报期前）② 本地文档目录（默认 ~/feishu-workspace，
// 即飞书同步的会议纪要/周报档案，RESEARCH_INDEX_ROOTS 冒号分隔可改；置空串=显式关闭，测试用）。
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { cutoffInstant } from './contracts.js';
import { resolveResearchIndexRoots } from '../../config/researchIndexRoots.js';

export interface IndexTerm {
  term: string;
  count: number;
}
export type IndexDB = Pick<PoolClient, 'query'>;

function indexRoots(): string[] {
  const roots = resolveResearchIndexRoots();
  const list = roots === null ? [path.join(os.homedir(), 'feishu-workspace')] : roots;
  return list.map((p) => p.trim().replace(/^~(?=\/|$)/, os.homedir())).filter(Boolean);
}

const SKIP_DIRS = new Set(['node_modules', '_out', 'out', 'dist', '.git']);
const MAX_DEPTH = 6;
const MAX_FILE_BYTES = 512 * 1024;
const LIST_TTL = 10 * 60_000;
const CONTENT_TTL = 10 * 60_000;
const CONTENT_CACHE_MAX = 600;
const SCAN_BUDGET = 4000;

let listCache: { files: string[]; at: number } | null = null;
const contentCache = new Map<string, { text: string; at: number }>();

export function resetIndexCache() {
  listCache = null;
  contentCache.clear();
}

function listDocs(dir: string, out: string[], depth: number) {
  if (depth > MAX_DEPTH || out.length >= 60000) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listDocs(p, out, depth + 1);
    else if (/\.(md|txt|markdown)$/i.test(e.name)) out.push(p);
  }
}

function corpusFiles(): string[] {
  if (listCache && Date.now() - listCache.at < LIST_TTL) return listCache.files;
  const files: string[] = [];
  for (const root of indexRoots()) listDocs(root, files, 0);
  listCache = { files, at: Date.now() };
  return files;
}

function docText(file: string): string | null {
  const hit = contentCache.get(file);
  if (hit && Date.now() - hit.at < CONTENT_TTL) return hit.text;
  let text: string | null = null;
  try {
    const st = fs.statSync(file);
    if (st.size > 0 && st.size <= MAX_FILE_BYTES) text = fs.readFileSync(file, 'utf8').slice(0, 65536).toLowerCase();
  } catch {
    return null;
  }
  if (contentCache.size >= CONTENT_CACHE_MAX) {
    const oldest = contentCache.keys().next().value;
    if (oldest !== undefined) contentCache.delete(oldest);
  }
  contentCache.set(file, { text: text ?? '', at: Date.now() });
  return text;
}

/** 本地文档语料中含该词的文件数（每词有扫描预算，超预算即停）。 */
export function countLocalFiles(term: string) {
  const needle = term.toLowerCase();
  if (!needle) return 0;
  let n = 0;
  let scanned = 0;
  for (const f of corpusFiles()) {
    if (scanned >= SCAN_BUDGET) break;
    scanned++;
    const text = docText(f);
    if (text && text.includes(needle)) n++;
  }
  return n;
}

function pattern(term: string) {
  return '%' + term.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
}

export async function countTerm(db: IndexDB, ws: string, term: string, cutoffIso: string) {
  const r = await db.query(
    `SELECT count(*)::int AS n FROM assets
    WHERE workspace_id=$1 AND is_deleted IS NOT TRUE AND is_hidden IS NOT TRUE
    AND length(trim(content))>0 AND coalesce(updated_at,created_at)<=$2
    AND (title ILIKE $3 OR content ILIKE $3)`,
    [ws, cutoffIso, pattern(term)],
  );
  return r.rows[0]?.n ?? 0;
}

/** 双语料合计：库内 assets + 本地文档目录。 */
export async function totalHits(db: IndexDB, ws: string, term: string, cutoffIso: string) {
  return (await countTerm(db, ws, term, cutoffIso)) + countLocalFiles(term);
}

export async function buildInternalIndex(
  db: IndexDB,
  ws: string,
  sources: string[],
  cutoffIso: string,
  cap = 30,
): Promise<IndexTerm[]> {
  const out: IndexTerm[] = [];
  for (const term of indexTerms(sources, cap)) {
    out.push({ term, count: await totalHits(db, ws, term, cutoffIso) });
  }
  return out;
}

const norm = (s: string) => s.toLowerCase();

type AuditRun = { issue_date: string; input: { config: { cutoff: string; timezone: string } } };

/** 选题产出后的代码侧复核：key/mechanism 回查双语料命中数并挂到 indexHits；
 *  声称内部密度 N≥3 但索引零命中的题目降级观察（T8 虚报拦截）。 */
export async function auditTopics(
  db: IndexDB,
  ws: string,
  r: AuditRun,
  result: { topics?: any[]; rejected?: any[]; funnel?: any; byTopic?: Record<string, { internalIds: string[] }> },
) {
  const cutoff = cutoffInstant(r.issue_date, r.input.config.cutoff, r.input.config.timezone);
  const topics: any[] = [];
  const rejected = [...(result.rejected ?? [])];
  for (const t of result.topics ?? []) {
    // 新流水线已用实际引文计算 N/S。保留逐题查询的快照，缺失也不推断为零。
    if (Array.isArray(result.byTopic?.[t.key]?.internalIds)) {
      topics.push(t);
      continue;
    }
    const keyHit = await totalHits(db, ws, norm(t.key), cutoff);
    const mechHit = await totalHits(db, ws, norm(t.mechanism), cutoff);
    const hits = Math.max(keyHit, mechHit);
    if ((t.density?.N ?? 0) >= 3 && hits === 0) {
      rejected.push({
        title: t.title,
        mechanism: t.mechanism,
        reason: '内部密度声明 N=' + t.density.N + ' 但本地索引零命中，降级观察',
      });
      continue;
    }
    topics.push({ ...t, indexHits: hits });
  }
  const moved = (result.topics ?? []).length - topics.length;
  const funnel = result.funnel
    ? {
        ...result.funnel,
        selected: result.funnel.selected - moved,
        rejectedCount: result.funnel.rejectedCount + moved,
      }
    : undefined;
  return { ...result, topics, rejected, ...(funnel ? { funnel } : {}) };
}

export function indexTerms(sources: string[], cap = 30): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (t: string) => {
    const k = t.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push(t);
  };
  for (const src of sources) {
    for (const tok of src.split(/[^0-9A-Za-z\u4e00-\u9fff]+/)) {
      const term = tok.trim();
      if (term.length < 2) continue;
      add(term);
      // 长 CJK 串无法靠分隔符切词：4 字窗 2 字步进滑块（词界落在 vm46 INDEX 粒度：代销公募/风险评级）。
      if (/^[\u4e00-\u9fff]+$/.test(term) && term.length > 4) {
        for (let i = 2; i < term.length; i += 2) {
          add(term.slice(i, i + 4));
        }
      }
      if (out.length >= cap) return out;
    }
  }
  return out;
}
