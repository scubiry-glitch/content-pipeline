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
}

export interface ConsistencyEvidence {
  meetingId: string;
  title: string;
  date: string;
  note?: string;
}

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

export function buildConsistencyAudit(facts: ConsistencyFacts): ConsistencyAudit {
  const findings: ConsistencyFinding[] = [];

  // 1. 董事反复追问仍未闭环的关切
  const chronicConcerns = facts.repeatedConcerns.filter((c) => c.raisedCount >= 3);
  if (facts.repeatedConcerns.length > 0) {
    const pool = chronicConcerns.length > 0 ? chronicConcerns : facts.repeatedConcerns;
    const top = pool.slice(0, 3);
    findings.push({
      kind: 'repeated_unanswered_concerns',
      severity: chronicConcerns.length > 0 ? 'high' : 'medium',
      text: `${pool.length} 项董事关切被反复追问 ${chronicConcerns.length > 0 ? '3 次以上' : '2 次以上'} 仍未结案，重点包括 ${top.map((c) => `${c.directorName}（${c.raisedCount} 次：「${c.topic.slice(0, 26)}」）`).join('、')}。`,
      evidence: [],
    });
  }

  // 2. 决策沿革中已被推翻/改口的口径
  if (facts.supersededDecisions.length > 0) {
    const first = facts.supersededDecisions[0];
    findings.push({
      kind: 'decision_reversal',
      severity: 'high',
      text: `决策沿革中有 ${facts.supersededDecisions.length} 项历史拍板已被推翻或修订（如 ${first.date}「${first.title.slice(0, 30)}」${first.supersededByTitle ? ` → 改为「${first.supersededByTitle.slice(0, 24)}」` : ''}），若简报仍沿用旧口径将被当场拆穿。`,
      evidence: facts.supersededDecisions.slice(0, 4).map((d) => ({
        meetingId: d.meetingId, title: d.meetingTitle, date: d.date, note: d.title,
      })),
    });
  }

  // 3. 预读包目录与董事高频关切脱节
  if (facts.latestBrief && facts.repeatedConcerns.length > 0) {
    const tocBlob = facts.latestBrief.tocTitles.join(' ').toLowerCase();
    const unaddressed = facts.repeatedConcerns.filter((c) => {
      const keywords = c.topic.slice(0, 12).replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '');
      return keywords.length >= 2 && !tocBlob.includes(keywords.slice(0, 3).toLowerCase());
    });
    if (unaddressed.length > 0) {
      findings.push({
        kind: 'brief_coverage_drift',
        severity: 'medium',
        text: `最新简报「${facts.latestBrief.boardSession} v${facts.latestBrief.version}」（${facts.latestBrief.tocTitles.length} 章节）疑似未正面覆盖 ${unaddressed.length}/${facts.repeatedConcerns.length} 项高频董事关切，例如「${unaddressed[0].topic.slice(0, 34)}」。`,
        evidence: [],
      });
    }
  }

  // 4. 逾期承诺敞口
  if (facts.lateCommitments.length > 0) {
    const worst = facts.lateCommitments[0];
    findings.push({
      kind: 'overdue_commitments_exposure',
      severity: facts.lateCommitments.length >= 5 ? 'high' : 'medium',
      text: `承诺账本中仍有 ${facts.lateCommitments.length} 条高优逾期承诺暴露在台面上（最长逾期 ${worst.overdueDays} 天：「${worst.text.slice(0, 28)}」，责任人 ${worst.ownerName}），上会前必须准备好真实进度口径。`,
      evidence: facts.lateCommitments
        .filter((c) => c.meetingId)
        .slice(0, 4)
        .map((c) => ({ meetingId: c.meetingId!, title: c.meetingTitle || '会议记录', date: c.meetingDate, note: c.text.slice(0, 60) })),
    });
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
  });
  return createHash('sha256').update(canon).digest('hex');
}
