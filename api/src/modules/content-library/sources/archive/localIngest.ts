// Mac mini 本机文档抽取：照搬 vm46 `99wiki/scripts/archive-ingest.mjs`（ADR-006 P6.1）。
// 原件只来自 feishu-archive.sync 拉到 ~/Archives/content-pipeline 的已校验对象（按 SHA-256 存放），
// 产物与 vm46 相同：本机 archive_raw_records / archive_raw_record_paths 各一行，再由 archive-import 导成知识库文档。
// 抽取工具与 vm46 同版本：pandoc 3.9.0.2（docx / pptx）、pypdf 6.13.0（pdf），md / txt 原样读。
// 不照搬的部分：vm46 的 documents.json 投影（那是 115 看板读 124 库的产物，与本机无关）、内存阈值检查。
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { PoolClient } from 'pg';
import type { ArchiveDomain } from './document.js';
import { resolveArchiveTools } from '../../../../config/archiveToolchain.js';

export type ArchiveChannel = 'feishu' | 'wechat' | 'projects';
export interface Candidate {
  domain: ArchiveDomain;
  channel: ArchiveChannel;
  /** 相对来源目录（<库>/<来源>/）的路径 */
  path: string;
  sha: string;
  size: number;
  /** 原件在 vm46 上的修改时间（rsync -t 保留），去版本时取最新 */
  mtimeMs: number;
}

export const CONFIDENTIAL_KEYS = ['商密', '保密', '行内', '仅限', '内部', '未公开', '薪酬', '客户名单'];
export const EXTENSIONS = new Set(['.md', '.txt', '.docx', '.pptx', '.pdf']);
const SKIP_NAMES = /^(INDEX|README|CONTEXT|AGENTS)$/i;
const SKIP_DIRS = new Set(['.git', '.obsidian', 'node_modules', 'dist', 'backups', '_drafts']);
export const MAX_FILE_BYTES = 104857600;
/** 原件同步的来源；98wiki 保留两通道，其余来源各有三个通道。 */
export const ROOTS: ReadonlyArray<{ domain: Candidate['domain']; channel: ArchiveChannel }> = [
  { domain: '99wiki', channel: 'feishu' },
  { domain: '99wiki', channel: 'wechat' },
  { domain: '99wiki', channel: 'projects' },
  { domain: '98wiki', channel: 'feishu' },
  { domain: '98wiki', channel: 'projects' },
  { domain: 'public-affairs', channel: 'feishu' },
  { domain: 'public-affairs', channel: 'wechat' },
  { domain: 'public-affairs', channel: 'projects' },
];

/** vm46 walk() 的过滤规则：辅助文件、跳过目录、不支持的扩展名、索引类文件名 */
export function isCandidatePath(relative: string): boolean {
  const parts = relative.split('/');
  const name = parts[parts.length - 1];
  if (!name || name.startsWith('._') || name === '.DS_Store') return false;
  // 比 vm46 多一条：跳过所有隐藏目录（如对端正在传的 .rsync-tmp/ 半成品）
  if (parts.slice(0, -1).some((dir) => SKIP_DIRS.has(dir) || dir.startsWith('.'))) return false;
  const ext = path.extname(name).toLowerCase();
  return EXTENSIONS.has(ext) && !SKIP_NAMES.test(path.basename(name, ext));
}

/** 去掉 PDF 坏编码带出的 NUL 与控制字符（与 vm46 sanitizeSqlText 相同） */
export function sanitizeText(s: string): string {
  return String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, ' ');
}

function stripMd(s: string) {
  return s
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`|-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const VERSION_SUFFIXES = [
  /\s*[（(]?(修订版|完整合并版|权属口径修订版|风险机制完善版|城市准入与治理架构版|内部讨论稿|初稿|定稿|终稿|送审稿|征求意见稿)[）)]?\s*$/,
  /\s*[（(]?v\d+(\.\d+)*[）)]?\s*$/i,
  /\s*[-_]\s*(副本|copy|final|draft|v\d+)\s*$/i,
  /\s*[-_]\s*(文本提取|text extract)\s*$/i,
  /\s+\([^)]*(修订|合并|更新|最终|final)[^)]*\)\s*$/i,
];

export function normalizeTitle(title: string): string {
  let normalized = title.trim();
  for (const re of VERSION_SUFFIXES) {
    const prev = normalized;
    normalized = normalized.replace(re, '').trim();
    if (normalized !== prev) break;
  }
  return normalized || title.trim();
}

const FILE_DATE = /(20\d{2})[-_]?(\d{2})[-_]?(\d{2})/;
const DATE_PREFIX = /^20\d{2}[-_]?\d{2}[-_]?\d{2}[-_ ]*/;

/** 同一标题（去版本后缀）、同一文件名日期、同一来源只留修改时间最新的一份 */
export function dedupLatestVersions<T extends Candidate>(candidates: readonly T[]): T[] {
  const byKey = new Map<string, T>();
  for (const c of candidates) {
    const name = path.basename(c.path);
    const base = path.basename(name, path.extname(name));
    const m = base.match(FILE_DATE);
    const date = m ? `${m[1]}-${m[2]}-${m[3]}` : '0000-00-00';
    const rawTitle = base.replace(DATE_PREFIX, '').replace(/[_·]+/g, ' ').trim();
    const key = `${normalizeTitle(rawTitle)}::${date}::${c.domain}/${c.channel}`;
    const existing = byKey.get(key);
    if (!existing || c.mtimeMs > existing.mtimeMs) byKey.set(key, c);
  }
  return [...byKey.values()];
}

/** 文件名没有日期时，取正文开头 2000 字里第一个合理日期 */
export function inferBodyDate(body: string, now = new Date()): string | null {
  const head = String(body || '').slice(0, 2000);
  const re = /(20\d{2})\s*[-_/.年]?\s*(\d{1,2})\s*[-_/.月]?\s*(\d{1,2})/g;
  const maxYear = now.getFullYear() + 1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(head))) {
    const y = +m[1];
    const mo = +m[2];
    const d = +m[3];
    if (y >= 2015 && y <= maxYear && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  return null;
}

/** 保留历史 source_path 格式；新来源以独立目录前缀记录。 */
export function sourcePath(c: Pick<Candidate, 'domain' | 'channel' | 'path'>): string {
  return c.domain === '99wiki' ? `${c.channel}/${c.path}` : `${c.domain}/${c.channel}/${c.path}`;
}

export function documentMetadata(c: Pick<Candidate, 'domain' | 'channel' | 'path'>, raw: string, now = new Date()) {
  const name = path.basename(c.path);
  const ext = path.extname(name).toLowerCase();
  const base = path.basename(name, ext);
  const titleFromH1 = ext === '.md' ? raw.match(/^#\s+(.+)$/m)?.[1] : null;
  const title = (titleFromH1 || base.replace(DATE_PREFIX, '').replace(/[_·]+/g, ' ')).trim().slice(0, 180);
  const body = ext === '.md' ? stripMd(raw) : raw.replace(/\s+/g, ' ').trim();
  const m = base.match(FILE_DATE);
  let date: string | null = m ? `${m[1]}-${m[2]}-${m[3]}` : null;
  let dateSource: 'filename' | 'body' | null = m ? 'filename' : null;
  if (!date) {
    date = inferBodyDate(body, now);
    if (date) dateSource = 'body';
  }
  const reasons = CONFIDENTIAL_KEYS.filter((key) => `${name}\n${raw.slice(0, 1000)}`.includes(key));
  const len = body.length;
  const hasConclusion = /结论|建议|综上|因此|核心观点|要点|决策|方案/.test(body);
  const score = Math.min(
    5,
    Math.round(((len >= 3000 ? 4.2 : len >= 1500 ? 3.4 : len >= 500 ? 2.6 : 1.6) + (hasConclusion ? 0.4 : 0)) * 100) / 100,
  );
  const head = `${title} ${body.slice(0, 300)}`;
  const subject = /江苏银行|苏银|个贷|经营贷|消费贷|信用卡|零售信贷|私行|理财|住建|授信|银行|金融|风控/.test(head)
    ? '江苏银行'
    : /贝壳|租房|长租|房源|租赁托管|安居/.test(head)
      ? '贝壳租房'
      : /99wiki|dashboard|故事线|知识库/.test(head)
        ? '99wiki Dashboard'
        : '未归类文档';
  const tier: 'high' | 'mid' | 'low' = score >= 3.2 ? 'high' : score >= 2.2 ? 'mid' : 'low';
  return { rel: sourcePath(c), title, body, date, dateSource, reasons, subject, score, tier };
}

export interface ExtractTools {
  pandoc: string;
  python: string;
}
export const defaultTools = (): ExtractTools => resolveArchiveTools();

const PYPDF = 'import sys\nfrom pypdf import PdfReader\nr=PdfReader(sys.argv[1])\nprint("\\n".join((p.extract_text() or "") for p in r.pages))';

/** 对象文件没有扩展名，pandoc 要显式给 -f（vm46 靠扩展名推断，结果相同） */
export function extractText(file: string, ext: string, tools: ExtractTools): { raw: string; method: string; error?: string } {
  const opts = { encoding: 'utf8' as const, timeout: 90000, maxBuffer: 16 * 1024 * 1024 };
  try {
    if (ext === '.md' || ext === '.txt') return { raw: readFileSync(file, 'utf8'), method: 'text' };
    if (ext === '.docx' || ext === '.pptx') {
      return { raw: execFileSync(tools.pandoc, ['-f', ext.slice(1), '-t', 'plain', '--wrap=none', file], opts), method: 'pandoc' };
    }
    if (ext === '.pdf') return { raw: execFileSync(tools.python, ['-c', PYPDF, file], opts), method: 'pypdf' };
  } catch (error) {
    return { raw: '', error: String((error as Error).message || error).slice(0, 180), method: ext.slice(1) };
  }
  return { raw: '', error: 'unsupported', method: ext.slice(1) };
}

export interface IngestOptions {
  archiveRoot: string;
  candidates: readonly Candidate[];
  apply: boolean;
  limit?: number;
  tools?: ExtractTools;
  now?: Date;
}

/**
 * 与 vm46 main() 相同的三步：按来源去版本 → 已知指纹只补路径 → 新指纹抽取并写入。
 * 由调用方管理事务；apply=false 时只统计、不写库。
 */
export async function runLocalIngest(db: PoolClient, options: IngestOptions) {
  const { archiveRoot, apply, limit } = options;
  const tools = options.tools ?? defaultTools();
  const now = options.now ?? new Date();
  const eligible = options.candidates.filter((c) => isCandidatePath(c.path));
  const deduped = dedupLatestVersions(eligible);
  const counts = { scanned: deduped.length, versionDropped: eligible.length - deduped.length, inserted: 0, deduped: 0, extracted: 0, skipped: 0, failed: 0 };
  const known = new Set<string>(
    (await db.query<{ sha256: string }>('SELECT sha256 FROM archive_raw_records WHERE sha256 = ANY($1)', [deduped.map((c) => c.sha)])).rows.map(
      (r) => r.sha256,
    ),
  );
  const errors: { sha: string; path: string; error: string }[] = [];
  let processedNew = 0;
  for (const c of deduped) {
    if (c.size > MAX_FILE_BYTES) {
      counts.skipped++;
      continue;
    }
    const meta = documentMetadata(c, '', now);
    const file = path.join(archiveRoot, '.state/objects', c.domain, c.sha);
    const absolute = path.join(archiveRoot, c.domain, c.channel, c.path);
    const mtime = new Date(c.mtimeMs).toISOString();
    const pathRow = [meta.rel, absolute, c.domain, c.channel, c.size, mtime, c.sha];
    const upsertPath = `INSERT INTO archive_raw_record_paths (raw_record_id, source_path, absolute_source_path, source_domain, source_channel, byte_size, source_mtime)
      SELECT id, $1, $2, $3, $4, $5, $6 FROM archive_raw_records WHERE sha256 = $7
      ON CONFLICT (raw_record_id, source_path) DO UPDATE SET last_seen_at = now(), byte_size = EXCLUDED.byte_size, source_mtime = EXCLUDED.source_mtime`;
    if (known.has(c.sha)) {
      if (apply) await db.query(upsertPath, pathRow);
      counts.deduped++;
      continue;
    }
    if (limit !== undefined && processedNew >= limit) continue;
    processedNew++;
    const ext = path.extname(c.path).toLowerCase();
    const extracted = extractText(file, ext, tools);
    const raw = sanitizeText(extracted.raw || '');
    const populated = documentMetadata(c, raw, now);
    const ok = Boolean(raw.trim());
    if (ok) counts.extracted++;
    else {
      counts.failed++;
      errors.push({ sha: c.sha, path: meta.rel, error: extracted.error ?? 'empty_text' });
    }
    counts.inserted++;
    if (!apply) continue;
    const provenance = {
      extractor: extracted.method,
      originalRelativePath: populated.rel,
      root: `${c.domain}/${c.channel}`,
      dateSource: populated.dateSource,
      host: 'mac-mini',
      ingest: 'archive-ingest-local@P6.1',
    };
    await db.query(
      `INSERT INTO archive_raw_records (
        sha256, document_id, title, source_domain, source_channel, source_path, original_filename, mime_type, byte_size, source_mtime, document_date,
        confidential, confidentiality_reasons, extracted_text, text_sha256, extraction_status, extraction_error, subject, group_name, summary, body_full,
        signal_score, signal_tier, provenance
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12,$13::text[],$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24::jsonb)
      ON CONFLICT (sha256) DO UPDATE SET last_seen_at = now(), confidential = archive_raw_records.confidential OR EXCLUDED.confidential,
        confidentiality_reasons = ARRAY(SELECT DISTINCT unnest(archive_raw_records.confidentiality_reasons || EXCLUDED.confidentiality_reasons)),
        updated_at = now()`,
      [
        c.sha,
        `DOC-SHA256-${c.sha.slice(0, 16).toUpperCase()}`,
        populated.title || path.basename(c.path),
        c.domain,
        c.channel,
        populated.rel,
        path.basename(c.path),
        ext.slice(1),
        c.size,
        mtime,
        populated.date,
        populated.reasons.length > 0,
        populated.reasons,
        raw || null,
        raw ? createHash('sha256').update(raw).digest('hex') : null,
        ok ? 'success' : 'failed',
        extracted.error ?? null,
        populated.subject || '未归类',
        `文档/${c.domain}/${c.channel}`,
        populated.body.slice(0, 200),
        populated.body.slice(0, 6000),
        populated.score,
        populated.tier,
        JSON.stringify(provenance),
      ],
    );
    await db.query(upsertPath, pathRow);
  }
  return { ...counts, errors };
}

/** 读 feishu-archive.sync 的原件清单（catalog.sqlite3）。旧清单没有 channel 列时都是 feishu。 */
export async function loadCatalog(archiveRoot: string): Promise<Candidate[]> {
  // node:sqlite 是 Node 22 内置模块，当前 @types/node 还没有它的声明
  interface SqliteDb {
    prepare(sql: string): { all(): unknown[] };
    close(): void;
  }
  const sqliteModule = 'node:sqlite';
  const { DatabaseSync } = (await import(sqliteModule)) as { DatabaseSync: new (file: string, opts: { readOnly: boolean }) => SqliteDb };
  const db = new DatabaseSync(path.join(archiveRoot, '.state/catalog.sqlite3'), { readOnly: true });
  try {
    const cols = (db.prepare('PRAGMA table_info(originals)').all() as { name: string }[]).map((r) => r.name);
    const channel = cols.includes('channel') ? 'channel' : "'feishu'";
    const rows = db.prepare(`SELECT domain, ${channel} AS channel, path, sha, size FROM originals`).all() as {
      domain: Candidate['domain'];
      channel: ArchiveChannel;
      path: string;
      sha: string;
      size: number;
    }[];
    return rows.map((r) => {
      let mtimeMs = 0;
      try {
        mtimeMs = statSync(path.join(archiveRoot, '.state/objects', r.domain, r.sha)).mtimeMs;
      } catch {
        // 对象缺失时按最旧处理；抽取时会记失败
      }
      return { ...r, mtimeMs };
    });
  } finally {
    db.close();
  }
}
