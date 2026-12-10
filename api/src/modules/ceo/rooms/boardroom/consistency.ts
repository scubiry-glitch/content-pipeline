// Boardroom · 口径一致性审查（CEO 房间标志 AI 功能 P5-5，见 03-architecture/ADR/006-ceo-rooms-redesign-2026-12-08.md）
//
// 核心问题：你上次对董事会说的，和这次材料/最新决策哪里对不上？最可能被追问的那一句是什么？
// 本文件只放纯函数：确定性矛盾与风险汇总、模型输出解析、输入指纹。查库与 1 次模型调用在 consistencyRun.ts。

import { createHash } from 'node:crypto';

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

export interface ConsistencyFacts {
  latestBrief: BriefSummary | null;
  previousBrief: BriefSummary | null;
  supersededDecisions: ConsistencyDecision[];
  recentDecisions: ConsistencyDecision[];
  repeatedConcerns: DirectorConcernItem[];
  lateCommitments: LateCommitmentItem[];
  /** 可选：老调用方不传时按空处理 */
  closedIssues?: ClosedIssueItem[];
}

export interface ConsistencyEvidence {
  meetingId: string;
  title: string;
  date: string;
  note?: string;
}

/**
 * `brief_coverage_drift` 保留在类型里只为渲染历史 payload；G-B10-5 起规则层
 * 不再产出它（前 3 字子串匹配系统性误报，换判定方法前下线）。
 */
export type ConsistencyFindingKind =
  | 'repeated_unanswered_concerns'
  | 'decision_reversal'
  | 'brief_coverage_drift'
  | 'overdue_commitments_exposure';

export interface ConsistencyFinding {
  kind: ConsistencyFindingKind;
  severity: 'high' | 'medium' | 'low';
  text: string;
  evidence: ConsistencyEvidence[];
}

export interface ConsistencyLlmParsed {
  headline: string | null;
  mismatches: Array<{ topic: string; saidBefore: string; realityNow: string }>;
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
    },
    findings,
  };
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
  });
  return createHash('sha256').update(canon).digest('hex');
}
