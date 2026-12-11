// Boardroom 文本工具（ADR-006 P6.12）
// - stripBriefRefCodes：一页纸正文里模型留下的内部编号（[MD13] / [MA20] / [main/fd66a903]）对读者没有意义，渲染前去掉
// - buildBringList：「带什么清单」——直接由口径审查 + 该交代的承诺拼出来，不调模型，每次打开都是最新

/** 去掉 L3 片段标签（[MD01] [MA20] [QN3] …）和战略线编号（[main/xxxx] [branch/…] [drift/…]），并清掉因此留下的空括号 */
export function stripBriefRefCodes(md: string): string {
  return md
    .replace(/\[(?:main|branch|drift)\/[0-9a-z]{4,}\]\s*/gi, '')
    .replace(/\[[A-Z]{1,3}\d{1,3}(?:\s*[,，、]\s*[A-Z]{1,3}\d{1,3})*\]/g, '')
    .replace(/（\s*[，、,]?\s*）/g, '')
    .replace(/\(\s*[,，、]?\s*\)/g, '')
    .replace(/[ \t]{2,}/g, ' ');
}

export interface BringAudit {
  headline: string | null;
  questions: Array<{ q: string }>;
  mismatches: Array<{ topic: string; saidBefore: string; realityNow: string }>;
  toughestSentence: { director: string; quote: string } | null;
  generatedAt: string;
  audienceMode?: 'directors' | 'report_audience';
}

export interface BringPromise {
  what: string;
  owner: string | null;
  due_at: string | null;
  owner_is_director?: boolean;
  overdue?: boolean;
}

export interface BringList {
  audience: string;
  headline: string | null;
  questions: string[];
  mismatches: BringAudit['mismatches'];
  toughest: BringAudit['toughestSentence'];
  promises: Array<{ what: string; owner: string; note: string }>;
  promisesMore: number;
  generatedAt: string | null;
}

const DAY_MS = 86_400_000;
const GRACE_DAYS = 7;
export const BRING_PROMISE_LIMIT = 5;

function promiseNote(p: BringPromise, now: number): string {
  const parts: string[] = [];
  if (p.owner_is_director) parts.push('董事承担');
  if (p.overdue && p.due_at) {
    const days = Math.floor((now - Date.parse(p.due_at)) / DAY_MS) - GRACE_DAYS;
    if (days > 0) parts.push(`逾期 ${days} 天`);
  } else if (p.due_at) {
    parts.push(`截止 ${p.due_at.slice(0, 10)}`);
  }
  return parts.join(' · ');
}

/** promiseTotal：接口给的全部「该交代」条数（列表只取前 50） */
export function buildBringList(audit: BringAudit | null, promises: BringPromise[], promiseTotal: number = promises.length, now: number = Date.now()): BringList {
  const audience = audit?.audienceMode === 'report_audience' ? '汇报对象' : '董事';
  return {
    audience,
    headline: audit?.headline ?? null,
    questions: (audit?.questions ?? []).map((q) => q.q).filter(Boolean).slice(0, 3),
    mismatches: audit?.mismatches ?? [],
    toughest: audit?.toughestSentence ?? null,
    promises: promises.slice(0, BRING_PROMISE_LIMIT).map((p) => ({ what: p.what, owner: p.owner ?? '—', note: promiseNote(p, now) })),
    promisesMore: Math.max(0, Math.max(promiseTotal, promises.length) - Math.min(promises.length, BRING_PROMISE_LIMIT)),
    generatedAt: audit?.generatedAt ?? null,
  };
}

/** 复制用的 markdown（带去会场 / 贴进群） */
export function bringListMarkdown(list: BringList): string {
  const lines: string[] = ['# 下次董事会带什么', ''];
  if (list.headline) lines.push(`**一句话：** ${list.headline}`, '');
  if (list.questions.length) {
    lines.push('## 必须答得上的三个问题');
    list.questions.forEach((q, i) => lines.push(`${i + 1}. ${q}`));
    lines.push('');
  }
  if (list.mismatches.length) {
    lines.push('## 口径要对齐的地方');
    for (const m of list.mismatches) lines.push(`- **${m.topic}**：之前说「${m.saidBefore}」，现在「${m.realityNow}」`);
    lines.push('');
  }
  if (list.promises.length) {
    lines.push('## 要交代的承诺');
    for (const p of list.promises) lines.push(`- ${p.what}（${p.owner}${p.note ? ' · ' + p.note : ''}）`);
    if (list.promisesMore > 0) lines.push(`- 另有 ${list.promisesMore} 条`);
    lines.push('');
  }
  if (list.toughest) lines.push(`## 最可能被追问的一句（${list.toughest.director}）`, `> ${list.toughest.quote}`, '');
  return lines.join('\n').trimEnd() + '\n';
}

// ─── 口径错位 ↔ said_vs_reality_gap 发现配对（ConsistencyAudit 卡片与时间线共用） ───

export interface GapEvidence { meetingId?: string; assetId?: string; title: string; date: string; note?: string; side?: 'said' | 'reality' }
export interface GapFinding { kind: string; severity: 'high' | 'medium' | 'low'; text: string; evidence: GapEvidence[]; key?: string }
export interface GapMismatch { topic: string; saidBefore: string; realityNow: string }

/** 同话题的 said_vs_reality_gap 发现（文本以「话题」开头）并到对应错位上；没配上的发现留在 others */
export function pairMismatches<M extends GapMismatch, F extends GapFinding>(mismatches: M[], findings: F[]): { cards: Array<{ mismatch: M; finding?: F }>; others: F[] } {
  const used = new Set<F>();
  const cards = mismatches.map((mismatch) => {
    const finding = findings.find((f) => !used.has(f) && f.kind === 'said_vs_reality_gap' && f.text.startsWith(`「${mismatch.topic}」`));
    if (finding) used.add(finding);
    return { mismatch, finding };
  });
  return { cards, others: findings.filter((f) => !used.has(f)) };
}

/** 来源属于哪一边：新结果带 side；P6.12 之前的结果靠 note 前缀（「之前说：」/「现在：」）判断 */
export function evidenceSide(e: GapEvidence): 'said' | 'reality' | null {
  if (e.side) return e.side;
  if (e.note?.startsWith('之前说')) return 'said';
  if (e.note?.startsWith('现在')) return 'reality';
  return null;
}

export interface TimelinePoint { side: 'said' | 'reality'; t: number; date: string; title: string; href: string }
export interface TimelineRow { topic: string; saidBefore: string; realityNow: string; points: TimelinePoint[] }

/** 「口径 vs 现实」时间线的行：只保留有日期、能判断边的来源；一个点都没有的话题不出行 */
export function buildTimelineRows(mismatches: GapMismatch[], findings: GapFinding[]): TimelineRow[] {
  const rows: TimelineRow[] = [];
  for (const { mismatch, finding } of pairMismatches(mismatches, findings).cards) {
    const points: TimelinePoint[] = [];
    for (const e of finding?.evidence ?? []) {
      const side = evidenceSide(e);
      const t = Date.parse(e.date);
      if (!side || !Number.isFinite(t)) continue;
      const href = e.assetId ? `/assets/${e.assetId}` : e.meetingId ? `/meeting/${e.meetingId}/a` : '';
      points.push({ side, t, date: e.date.slice(0, 10), title: e.title, href });
    }
    if (points.length) rows.push({ topic: mismatch.topic, saidBefore: mismatch.saidBefore, realityNow: mismatch.realityNow, points: points.sort((a, b) => a.t - b.t) });
  }
  return rows;
}
