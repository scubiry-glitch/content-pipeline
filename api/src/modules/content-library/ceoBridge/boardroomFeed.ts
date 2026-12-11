// ceoBridge/boardroomFeed.ts — App 2 给 CEO 董事会房间的公开只读数据桥（ADR-006 P6.10a）
//
// 董事会「口径一致性审计」原来只看会议。这里把知识库里的非会议材料按标题分成三类交给 CEO：
//   said      口径：提纲、汇报、讲话……（之前对外说了什么）
//   progress  进展：督办、清单、待办……（现在做到哪）
//   external  外部：新闻、研报、政策……（只当背景）
// 不读全文，只给 P6.4 已算好的 5W2H 与「原文有据」的事实核查，不新增模型调用。
// 规则 5：CEO 只经 content-library/index 调用本模块。设计见 03-architecture/ADR/006-p610-boardroom-kb.md。

import type { DatabaseAdapter } from '../types.js';

export type BoardroomDocKind = 'said' | 'progress' | 'external';

export interface BoardroomDocItem {
  assetId: string;
  title: string;
  /** YYYY-MM-DD，正文日期 */
  documentDate: string;
  kind: BoardroomDocKind;
  /** 原件指纹：CEO 侧拿它对照会议资产，已作为会议入库的文件不再当文档用 */
  sha256: string | null;
  who: string;
  what: string;
  when: string;
  howMuch: string;
  /** 事实核查里「原文有据」的论断，最多 3 条 */
  claims: string[];
}

export interface BoardroomDocumentFeed {
  said: BoardroomDocItem[];
  progress: BoardroomDocItem[];
  external: BoardroomDocItem[];
  stats: {
    scanned: number;
    meetingRecords: number;
    unclassified: number;
    collapsedVersions: number;
    sameDayCapped: number;
  };
}

export interface BoardroomFeedRow {
  id: string;
  title: string | null;
  created_at?: string | Date | null;
  archive: any;
}

export const BOARDROOM_FEED_LIMITS: Record<BoardroomDocKind, number> = { said: 8, progress: 6, external: 4 };
/** 同一天同一类最多收几份：同一批材料常有多个改名版本，不让它们挤满名额 */
export const BOARDROOM_FEED_PER_DAY = 2;

const MEETING_RECORD = /(纪要|逐字|转写|录音|会议记录|速记)/;
const PROGRESS = /(督办|清单|待办|台账|进展|进度|周报|月报|跟踪)/;
const EXTERNAL = /(新闻|资讯|行业|研报|政策|竞品)/;
const SAID = /(提纲|汇报|讲话|发言|致辞|报告|总结|部署|规划|方案)/;

/** 标题分类；会议记录归会议模块，返回 null。外部关键词比口径更具体（「行业研究报告」算外部），所以先判外部 */
export function classifyBoardroomDoc(title: string): BoardroomDocKind | 'meeting' | null {
  const t = title.trim();
  if (!t) return null;
  if (MEETING_RECORD.test(t)) return 'meeting';
  if (PROGRESS.test(t)) return 'progress';
  if (EXTERNAL.test(t)) return 'external';
  if (SAID.test(t)) return 'said';
  return null;
}

const VERSION_TOKENS: RegExp[] = [
  /\.(pptx?|docx?|pdf|xlsx?|md|txt)\b/gi,
  /[（(][^）)]*(版|稿|发|20\d{2})[^）)]*[）)]/g,
  /^收\s*20\d{6}\s*/,
  /20\d{2}[-_]?\d{2}([-_]?\d{2})?/g,
  /扩编版|文字版|底稿|他稿参考|参考稿|整合|\bword\b|\bppt\b/gi,
  /修订稿\s*\d*/g,
  /修订版|终稿|定稿|初稿|完整版|精简版|简版|清洗版|正式版|原件|高清|含待办|一一版/g,
  /行领导版|领导版/g,
  /第?[一二两三四五六七八九十\d]+稿/g,
  /[vV]\d+(\.\d+)*/g,
  /[一二两三四五六七八九十\d]+页版/g,
  /summary/gi,
];

/** 版本族：去掉版本尾巴与日期前缀后的标题，同一族只留最新一份 */
export function boardroomFamilyKey(title: string): string {
  let t = title.trim();
  for (const re of VERSION_TOKENS) t = t.replace(re, ' ');
  t = t.replace(/\d+\s*$/, '');
  const key = t.replace(/[^一-龥a-zA-Z0-9]/g, '').toLowerCase();
  return key || title.trim();
}

const clip = (v: unknown, n = 120) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

function dateOf(v: unknown): string | null {
  const m = typeof v === 'string' ? v.match(/^(\d{4}-\d{2}-\d{2})/) : null;
  return m ? m[1] : null;
}

function ts(v: unknown): number {
  const t = v instanceof Date ? v.getTime() : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : 0;
}

/** 纯函数：行 → 三类清单（窗口、排除、版本合并、上限） */
export function buildBoardroomFeed(
  rows: BoardroomFeedRow[],
  opts: { sinceDate: string; limits?: Partial<Record<BoardroomDocKind, number>> },
): BoardroomDocumentFeed {
  const limits = { ...BOARDROOM_FEED_LIMITS, ...(opts.limits ?? {}) };
  const stats = { scanned: rows.length, meetingRecords: 0, unclassified: 0, collapsedVersions: 0, sameDayCapped: 0 };
  const candidates: Array<BoardroomDocItem & { _created: number; _family: string }> = [];

  for (const r of rows) {
    const arc = r.archive && typeof r.archive === 'object' ? r.archive : {};
    const date = dateOf(arc.documentDate);
    if (!date || date < opts.sinceDate) continue;
    if (arc.signalTier === 'low' || arc.category === 'personal') continue;
    const title = String(r.title ?? '').trim();
    const kind = classifyBoardroomDoc(title);
    if (kind === 'meeting') { stats.meetingRecords++; continue; }
    if (!kind) { stats.unclassified++; continue; }
    const enr = arc.enrichment && typeof arc.enrichment === 'object' ? arc.enrichment : {};
    const w = enr.fiveW2H && typeof enr.fiveW2H === 'object' ? enr.fiveW2H : {};
    const claims = (Array.isArray(enr.factCheck?.claims) ? enr.factCheck.claims : [])
      .filter((c: any) => c?.status === '原文有据' && typeof c?.claim === 'string' && c.claim.trim())
      .slice(0, 3)
      .map((c: any) => clip(c.claim, 100));
    candidates.push({
      assetId: String(r.id),
      title,
      documentDate: date,
      kind,
      sha256: typeof arc.sha256 === 'string' && arc.sha256 ? arc.sha256 : null,
      who: clip(w.who),
      what: clip(w.what),
      when: clip(w.when),
      howMuch: clip(w.howMuch),
      claims,
      _created: ts(r.created_at),
      _family: `${kind}:${boardroomFamilyKey(title)}`,
    });
  }

  candidates.sort((a, b) => (a.documentDate === b.documentDate ? b._created - a._created : a.documentDate < b.documentDate ? 1 : -1));
  const seen = new Set<string>();
  const feed: BoardroomDocumentFeed = { said: [], progress: [], external: [], stats };
  for (const c of candidates) {
    if (seen.has(c._family)) { stats.collapsedVersions++; continue; }
    seen.add(c._family);
    if (feed[c.kind].length >= limits[c.kind]) continue;
    const sameDay = feed[c.kind].filter((d) => d.documentDate === c.documentDate).length;
    if (sameDay >= BOARDROOM_FEED_PER_DAY) { stats.sameDayCapped++; continue; }
    const { _created, _family, ...item } = c;
    feed[c.kind].push(item);
  }
  return feed;
}

/** 读本工作区（严格，不含共享工作区）的知识库文件，按正文日期取近 days 天 */
export async function getBoardroomDocumentFeed(
  db: DatabaseAdapter,
  workspaceId: string,
  opts: { days?: number; now?: Date; limits?: Partial<Record<BoardroomDocKind, number>> } = {},
): Promise<BoardroomDocumentFeed> {
  const days = opts.days ?? 90;
  const now = opts.now ?? new Date();
  const sinceDate = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const res = await db.query(
    `/* content:boardroom-feed */
     SELECT a.id::text AS id, a.title, a.created_at, a.metadata->'archive' AS archive
       FROM assets a
      WHERE a.workspace_id = $1::uuid
        AND a.type = 'file'
        AND (a.metadata->'archive'->>'documentDate') ~ '^\\d{4}-\\d{2}-\\d{2}'
        AND substring(a.metadata->'archive'->>'documentDate' from 1 for 10) >= $2
      ORDER BY a.created_at DESC
      LIMIT 2000`,
    [workspaceId, sinceDate],
  );
  return buildBoardroomFeed((res.rows ?? []) as BoardroomFeedRow[], { sinceDate, limits: opts.limits });
}
