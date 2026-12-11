// Boardroom · 口径一致性审查（CEO 房间标志 AI 功能 P5-5，见 03-architecture/ADR/006-ceo-rooms-redesign-2026-12-08.md）
//
// 核心问题：你上次对董事会说的，和这次材料/最新决策哪里对不上？最可能被追问的那一句是什么？
// 本文件只放纯函数：确定性矛盾与风险汇总、模型输出解析、输入指纹。查库与 1 次模型调用在 consistencyRun.ts。

import { createHash } from 'node:crypto';
import type { BoardroomDocItem } from '../../../content-library/index.js';

export interface BriefSummary {
  id: string;
  boardSession: string;
  version: number;
  date: string;
  tocTitles: string[];
}

export interface ConsistencyDecision {
  id: string;
  title: string;
  date: string;
  meetingId: string;
  meetingTitle: string;
  isCurrent: boolean;
  needsReview: boolean;
  supersededByTitle?: string | null;
}

export interface DirectorConcernItem {
  id: string;
  directorName: string;
  role: string;
  topic: string;
  raisedCount: number;
  raisedAt: string;
  /** 这条关切最早出现在哪场会议 —— 用来说明「谁在哪次会上问的」 */
  sourceMeetingId?: string | null;
  sourceMeetingTitle?: string | null;
  sourceMeetingDate?: string | null;
}

/** 规划台近 14 天办了的事。规则层用它把已闭环的悬案压下去（G-B10-6）。 */
export interface ClosedIssueItem {
  sourceKey: string;
  title: string;
  nextStep?: string | null;
}

export interface LateCommitmentItem {
  id: string;
  text: string;
  ownerName: string;
  overdueDays: number;
  meetingId: string | null;
  meetingTitle: string;
  meetingDate: string;
}

/** 知识库材料（P6.10）：已去掉作为会议入库的文件 */
export interface ConsistencyDocuments {
  said: BoardroomDocItem[];
  progress: BoardroomDocItem[];
  external: BoardroomDocItem[];
}

export interface ConsistencyFacts {
  latestBrief: BriefSummary | null;
  previousBrief: BriefSummary | null;
  supersededDecisions: ConsistencyDecision[];
  recentDecisions: ConsistencyDecision[];
  repeatedConcerns: DirectorConcernItem[];
  lateCommitments: LateCommitmentItem[];
  /** 可选：老调用方不传时按空处理 */
  closedIssues?: ClosedIssueItem[];
  /** 可选（P6.10）：知识库口径 / 进展 / 外部材料 */
  documents?: ConsistencyDocuments;
  /** 可选（P6.10）：工作区是否登记了董事；false 时「董事」按「汇报对象」处理 */
  hasDirectors?: boolean;
}

/** 证据指向一场会议（meetingId）或一份知识库文档（assetId），二者至少有一个 */
export interface ConsistencyEvidence {
  meetingId?: string;
  assetId?: string;
  title: string;
  date: string;
  note?: string;
  /** P6.12：口径差异里这条来源属于哪一边（之前说 / 现在），前端「口径 vs 现实」时间线用 */
  side?: 'said' | 'reality';
}

/**
 * `brief_coverage_drift` 保留在类型里只为渲染历史 payload；G-B10-5 起规则层
 * 不再产出它（前 3 字子串匹配系统性误报，换判定方法前下线）。
 */
export type ConsistencyFindingKind =
  | 'repeated_unanswered_concerns'
  | 'decision_reversal'
  | 'brief_coverage_drift'
  | 'overdue_commitments_exposure'
  /** P6.10：模型找出的「之前说的 vs 现在」差异，带经校验的来源（会议或文档） */
  | 'said_vs_reality_gap';

export interface ConsistencyFinding {
  kind: ConsistencyFindingKind;
  severity: 'high' | 'medium' | 'low';
  text: string;
  evidence: ConsistencyEvidence[];
}

export interface ConsistencyMismatch {
  topic: string;
  saidBefore: string;
  realityNow: string;
  /** P6.10：模型引用的来源编号（D1… 文档 / M1… 会议），解析后再按目录校验 */
  saidSources?: string[];
  realitySources?: string[];
}

export interface ConsistencyLlmParsed {
  headline: string | null;
  mismatches: ConsistencyMismatch[];
  toughestSentence: { director: string; quote: string } | null;
  questions: Array<{ q: string; finding: string }>;
}

export interface ConsistencyAudit {
  totals: {
    briefCount: number;
    latestSession: string | null;
    repeatedConcerns: number;
    supersededDecisions: number;
    recentDecisions: number;
    lateCommitments: number;
    /** P6.10：参与审计的知识库口径 / 进展材料份数 */
    saidDocs?: number;
    progressDocs?: number;
  };
  findings: ConsistencyFinding[];
}

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;

/** 归一化：去空白与标点，只留汉字/字母/数字 */
function normalizeText(s: string): string {
  return s.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').toLowerCase();
}

/**
 * 两段文字是否有「足够长」的共同片段。
 * 阈值 6 个字：覆蓋漂移那条老规则用前 3 字做子串匹配，系统性误报（P3-14），
 * 这里不复用那个思路——短词重叠不算命中。
 */
function sharesLongRun(a: string, b: string, minRun = 6): boolean {
  const x = normalizeText(a);
  const y = normalizeText(b);
  if (x.length < minRun || y.length < minRun) return false;
  for (let i = 0; i + minRun <= x.length; i++) {
    if (y.includes(x.slice(i, i + minRun))) return true;
  }
  return false;
}

/** 最新简报是否仍然沿用了这条被推翻的决策（标题前 8 字出现在目录里） */
function briefStillUses(brief: { tocTitles: string[] } | null, title: string): boolean {
  if (!brief) return false;
  const needle = normalizeText(title).slice(0, 8);
  if (needle.length < 4) return false;
  return brief.tocTitles.some((t) => normalizeText(t).includes(needle));
}

export function buildConsistencyAudit(facts: ConsistencyFacts): ConsistencyAudit {
  const findings: ConsistencyFinding[] = [];

  // 0. 规划台近 14 天已办结的，不再当悬案（G-B10-6）。
  //    以前规则层完全不看这个，同一件事可以年复一年以「新」出现。
  const closed = facts.closedIssues ?? [];
  const isClosed = (text: string) =>
    closed.some((c) => sharesLongRun(text, c.title) || (c.nextStep ? sharesLongRun(text, c.nextStep) : false));

  // 1. 董事反复追问仍未闭环的关切
  const openConcerns = facts.repeatedConcerns.filter((c) => !isClosed(c.topic));
  const chronicConcerns = openConcerns.filter((c) => c.raisedCount >= 3);
  if (openConcerns.length > 0) {
    const pool = chronicConcerns.length > 0 ? chronicConcerns : openConcerns;
    const top = pool.slice(0, 3);
    // 证据指向「最早提出这条关切的会议」——没有来源会议的就不给证据，
    // 也就不能算 high（下面的统一门禁会把它降成 medium）。
    const evidence: ConsistencyEvidence[] = pool
      .filter((c) => c.sourceMeetingId)
      .slice(0, 4)
      .map((c) => ({
        meetingId: c.sourceMeetingId!,
        title: c.sourceMeetingTitle || '会议记录',
        date: c.sourceMeetingDate || c.raisedAt,
        note: `${c.directorName} ${c.raisedCount} 次：${c.topic.slice(0, 60)}`,
      }));
    findings.push({
      kind: 'repeated_unanswered_concerns',
      severity: chronicConcerns.length > 0 ? 'high' : 'medium',
      text: `${pool.length} 项董事关切被反复追问 ${chronicConcerns.length > 0 ? '3 次以上' : '2 次以上'} 仍未结案，重点包括 ${top.map((c) => `${c.directorName}（${c.raisedCount} 次：「${c.topic.slice(0, 26)}」）`).join('、')}。`,
      evidence,
    });
  }

  // 2. 决策沿革中已被推翻/改口的口径（90 天窗内，见 consistencyRun 的 SQL）
  //    改口本身不是错，错的是「简报还在沿用旧口径」——只有这一种情况才 high。
  const reversals = facts.supersededDecisions.filter((d) => !isClosed(d.title));
  if (reversals.length > 0) {
    const first = reversals[0];
    const stillUsed = reversals.filter((d) => briefStillUses(facts.latestBrief, d.title));
    findings.push({
      kind: 'decision_reversal',
      severity: stillUsed.length > 0 ? 'high' : 'medium',
      text: stillUsed.length > 0
        ? `决策沿革中有 ${reversals.length} 项历史拍板已被推翻或修订，其中 ${stillUsed.length} 项仍出现在最新简报目录里（如「${stillUsed[0].title.slice(0, 28)}」），上会会被当场拆穿。`
        : `决策沿革中有 ${reversals.length} 项历史拍板已被推翻或修订（最近 ${first.date}「${first.title.slice(0, 30)}」${first.supersededByTitle ? ` → 改为「${first.supersededByTitle.slice(0, 24)}」` : ''}）。最新简报未沿用旧口径，知道即可。`,
      evidence: reversals.slice(0, 4).map((d) => ({
        meetingId: d.meetingId, title: d.meetingTitle, date: d.date, note: d.title,
      })),
    });
  }

  // 3. 预读包目录与董事高频关切脱节 —— 已下线（G-B10-5 / D-B4）。
  //    旧判定是「关切主题前 3 字是不是简报目录的子串」，中文里 3 个字几乎
  //    什么都命中，误报系统性存在。换判定方法之前不产出这条，也不留
  //    evidence 为空的 high。历史 payload 里的 brief_coverage_drift 仍然
  //    能被前端渲染（kind 保留在类型里）。

  // 4. 逾期承诺敞口
  if (facts.lateCommitments.length > 0) {
    const worst = facts.lateCommitments[0];
    findings.push({
      kind: 'overdue_commitments_exposure',
      severity: facts.lateCommitments.length >= 5 ? 'high' : 'medium',
      text: `承诺账本中有 ${facts.lateCommitments.length} 条承诺已逾期（最长 ${worst.overdueDays} 天：「${worst.text.slice(0, 28)}」，责任人 ${worst.ownerName}），上会前必须准备好真实进度口径。`,
      evidence: facts.lateCommitments
        .filter((c) => c.meetingId)
        .slice(0, 4)
        .map((c) => ({ meetingId: c.meetingId!, title: c.meetingTitle || '会议记录', date: c.meetingDate, note: c.text.slice(0, 60) })),
    });
  }

  // 统一门禁（G-B10-1）：high 必须能点开证据。喊得最响的那条结论如果
  // 一条证据都拿不出来，它就不该是 high —— 降级比让人去翻会议记录便宜。
  for (const f of findings) {
    if (f.severity === 'high' && f.evidence.length === 0) f.severity = 'medium';
  }

  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

  return {
    totals: {
      briefCount: (facts.latestBrief ? 1 : 0) + (facts.previousBrief ? 1 : 0),
      latestSession: facts.latestBrief ? `${facts.latestBrief.boardSession} v${facts.latestBrief.version}` : null,
      repeatedConcerns: facts.repeatedConcerns.length,
      supersededDecisions: facts.supersededDecisions.length,
      recentDecisions: facts.recentDecisions.length,
      lateCommitments: facts.lateCommitments.length,
      saidDocs: facts.documents?.said.length ?? 0,
      progressDocs: facts.documents?.progress.length ?? 0,
    },
    findings,
  };
}

function sourceCodes(v: unknown): string[] {
  return (Array.isArray(v) ? v : [])
    .map((x) => String(x ?? '').trim().toUpperCase())
    .filter((x) => /^[DM]\d{1,3}$/.test(x))
    .slice(0, 6);
}

/** 给模型的来源目录：文档编 D1…（口径在前、进展在后），会议编 M1…（按出现顺序去重）。外部材料只当背景，不编号 */
export interface ConsistencySourceCatalog {
  byCode: Map<string, ConsistencyEvidence>;
  docCode: Map<string, string>;
  meetingCode: Map<string, string>;
}

export function buildSourceCatalog(facts: ConsistencyFacts): ConsistencySourceCatalog {
  const byCode = new Map<string, ConsistencyEvidence>();
  const docCode = new Map<string, string>();
  const meetingCode = new Map<string, string>();
  const docs = [...(facts.documents?.said ?? []), ...(facts.documents?.progress ?? [])];
  for (const d of docs) {
    if (docCode.has(d.assetId)) continue;
    const code = `D${docCode.size + 1}`;
    docCode.set(d.assetId, code);
    byCode.set(code, { assetId: d.assetId, title: d.title, date: d.documentDate });
  }
  const addMeeting = (id: string | null | undefined, title: string, date: string) => {
    if (!id || meetingCode.has(id)) return;
    const code = `M${meetingCode.size + 1}`;
    meetingCode.set(id, code);
    byCode.set(code, { meetingId: id, title: title || '会议记录', date });
  };
  for (const d of facts.supersededDecisions) addMeeting(d.meetingId, d.meetingTitle, d.date);
  for (const d of facts.recentDecisions) addMeeting(d.meetingId, d.meetingTitle, d.date);
  for (const c of facts.lateCommitments) addMeeting(c.meetingId, c.meetingTitle, c.meetingDate);
  for (const c of facts.repeatedConcerns) addMeeting(c.sourceMeetingId, c.sourceMeetingTitle ?? '', c.sourceMeetingDate ?? c.raisedAt);
  return { byCode, docCode, meetingCode };
}

/**
 * 模型的差异 → 带证据的 finding（P6.10，用户决定「文档算证据」）。
 * - 只认目录里存在的编号，编造的来源直接丢掉；
 * - 「说的」和「现在」两边都有来源才是 high，只有一边是 medium，都没有不产出；
 * - 同一组来源只出一条（用户决定「同一件事算一条」，防模型重复）。
 */
export function mismatchFindings(mismatches: ConsistencyMismatch[], catalog: ConsistencySourceCatalog): ConsistencyFinding[] {
  const out: ConsistencyFinding[] = [];
  const seen = new Set<string>();
  const resolve = (codes: string[] | undefined, note: string, side: 'said' | 'reality') =>
    (codes ?? [])
      .map((c) => catalog.byCode.get(c))
      .filter((e): e is ConsistencyEvidence => !!e)
      .map((e) => ({ ...e, note, side }));
  for (const m of mismatches) {
    const said = resolve(m.saidSources, `之前说：${m.saidBefore.slice(0, 50)}`, 'said');
    const now = resolve(m.realitySources, `现在：${m.realityNow.slice(0, 50)}`, 'reality');
    if (said.length === 0 && now.length === 0) continue;
    const evidence: ConsistencyEvidence[] = [];
    const ids = new Set<string>();
    for (const e of [...said, ...now]) {
      const id = e.assetId ? `a:${e.assetId}` : `m:${e.meetingId}`;
      if (ids.has(id)) continue;
      ids.add(id);
      evidence.push(e);
    }
    const setKey = [...ids].sort().join('|');
    if (seen.has(setKey)) continue;
    seen.add(setKey);
    out.push({
      kind: 'said_vs_reality_gap',
      severity: said.length > 0 && now.length > 0 ? 'high' : 'medium',
      text: `「${m.topic}」：之前说「${m.saidBefore.slice(0, 45)}」，现在「${m.realityNow.slice(0, 45)}」。`,
      evidence: evidence.slice(0, 6),
    });
  }
  return out;
}

export function sortFindings(findings: ConsistencyFinding[]): ConsistencyFinding[] {
  return [...findings].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

export function parseConsistencyLlm(text: string): ConsistencyLlmParsed | null {
  const i = text.indexOf('{');
  const j = text.lastIndexOf('}');
  if (i < 0 || j <= i) return null;
  try {
    const o = JSON.parse(text.slice(i, j + 1));
    const mismatches = (Array.isArray(o?.mismatches) ? o.mismatches : [])
      .filter((x: any) => typeof x?.topic === 'string' && x.topic.trim())
      .slice(0, 3)
      .map((x: any) => ({
        topic: String(x.topic).trim(),
        saidBefore: String(x.saidBefore ?? '').trim(),
        realityNow: String(x.realityNow ?? '').trim(),
        saidSources: sourceCodes(x.saidSources),
        realitySources: sourceCodes(x.realitySources),
      }));
    const ts = o?.toughestSentence;
    const toughestSentence = ts && typeof ts.quote === 'string' && ts.quote.trim()
      ? { director: String(ts.director ?? '董事').trim(), quote: String(ts.quote).trim() }
      : null;
    const questions = (Array.isArray(o?.questions) ? o.questions : [])
      .filter((x: any) => typeof x?.q === 'string' && x.q.trim())
      .slice(0, 3)
      .map((x: any) => ({ q: String(x.q).trim(), finding: String(x.finding ?? '') }));
    return {
      headline: typeof o?.headline === 'string' ? o.headline.trim() : null,
      mismatches,
      toughestSentence,
      questions,
    };
  } catch {
    return null;
  }
}

export function consistencyMemberHash(facts: ConsistencyFacts): string {
  const canon = JSON.stringify({
    b1: facts.latestBrief ? `${facts.latestBrief.id}:${facts.latestBrief.version}` : null,
    b2: facts.previousBrief ? `${facts.previousBrief.id}:${facts.previousBrief.version}` : null,
    sd: facts.supersededDecisions.map((d) => d.id).sort(),
    rd: facts.recentDecisions.slice(0, 20).map((d) => d.id).sort(),
    c: facts.repeatedConcerns.map((c) => `${c.id}:${c.raisedCount}`).sort(),
    l: facts.lateCommitments.map((l) => l.id).sort(),
    // 已办结集合变化必须让缓存失效，否则「办完了但结论没变」会一直留着
    ci: (facts.closedIssues ?? []).map((c) => c.sourceKey).sort(),
    // P6.10：知识库材料与「有无董事」也是输入，变了才重跑
    dk: [...(facts.documents?.said ?? []), ...(facts.documents?.progress ?? []), ...(facts.documents?.external ?? [])]
      .map((d) => `${d.kind}:${d.assetId}:${d.documentDate}`)
      .sort(),
    hd: facts.hasDirectors ?? null,
  });
  return createHash('sha256').update(canon).digest('hex');
}
