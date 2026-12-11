// War Room · 事前验尸（CEO 房间标志 AI 功能 P5-4，见 03-architecture/ADR/006-ceo-rooms-redesign-2026-12-08.md）
//
// 核心问题：假设这个重大决策 6 个月后失败了，最可能的 3 个原因是什么？被否掉的方案里哪条其实更对？谁全程没发言？
// 本文件只放纯函数：高风险决策会议筛选、确定性发现、模型输出解析、输入指纹。查库与 1 次模型调用在 premortemRun.ts。

import { createHash } from 'node:crypto';

export interface PremortemDecision {
  id: string;
  title: string;
  rationale: string;
  proposerName: string | null;
  needsReview: boolean;
  weakestAssumptionGrade: string | null;
}

export interface PremortemCounterfactual {
  id: string;
  rejectedPath: string;
  trackingNote: string | null;
}

export interface PremortemTension {
  id: string;
  topic: string;
  intensity: number;
  summary: string;
}

export interface PremortemSilence {
  personName: string;
  anomalyScore: number;
  state: string;
}

export interface PremortemCase {
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
  decisions: PremortemDecision[];
  counterfactuals: PremortemCounterfactual[];
  tensions: PremortemTension[];
  silences: PremortemSilence[];
}

export interface PremortemFacts {
  windowWeeks: number;
  cases: PremortemCase[];
  /**
   * 本工作区窗口内**全部**决策会的分歧密度（被否方案 ×2 + 张力 ×2 + 沉默），用来判断主会议是否异常。
   * 缺省 = 没有基线，所有发现最高 medium（审计 §12 R-2 / D-R2）。
   */
  baseline?: { spanWeeks: number; items: Array<{ meetingId: string; score: number }> };
}

/** 基线至少覆盖这么多周、这么多场决策会，才允许判 high */
export const PREMORTEM_BASELINE_MIN_WEEKS = 8;
export const PREMORTEM_BASELINE_MIN_MEETINGS = 4;

/** 与 premortemRun.ts 取数 SQL 的排序口径一致 */
export function densityScore(c: Pick<PremortemCase, 'counterfactuals' | 'tensions' | 'silences'>): number {
  return c.counterfactuals.length * 2 + c.tensions.length * 2 + c.silences.length;
}

function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** 主会议与基线比较：insufficient = 历史不足，无法比较 */
export function compareWithBaseline(
  facts: PremortemFacts,
  primary: PremortemCase,
): { verdict: 'outlier' | 'typical' | 'insufficient'; p75: number | null; score: number } {
  const b = facts.baseline;
  const score = b?.items.find((i) => i.meetingId === primary.meetingId)?.score ?? densityScore(primary);
  if (!b || b.spanWeeks < PREMORTEM_BASELINE_MIN_WEEKS || b.items.length < PREMORTEM_BASELINE_MIN_MEETINGS) {
    return { verdict: 'insufficient', p75: null, score };
  }
  const p75 = quantile(b.items.map((i) => i.score).sort((x, y) => x - y), 0.75);
  return { verdict: score > p75 ? 'outlier' : 'typical', p75, score };
}

export interface PremortemEvidence {
  meetingId: string;
  title: string;
  date: string;
  note?: string;
}

export type PremortemFindingKind =
  | 'high_friction_decision'
  | 'counterfactual_shadow'
  | 'silent_stakeholders'
  | 'weak_assumption_warning';

export interface PremortemFinding {
  kind: PremortemFindingKind;
  severity: 'high' | 'medium' | 'low';
  text: string;
  evidence: PremortemEvidence[];
}

export interface PremortemLlmParsed {
  headline: string | null;
  failureModes: Array<{ title: string; cause: string; meetingId?: string }>;
  strongerRejected: string | null;
  questions: Array<{ q: string; finding: string }>;
}

export interface PremortemAudit {
  windowWeeks: number;
  target: {
    meetingId: string;
    meetingTitle: string;
    meetingDate: string;
    decisionCount: number;
    counterfactualCount: number;
    tensionCount: number;
    silenceCount: number;
    silentPeople: string[];
    topDecisions: string[];
  } | null;
  cases: Array<{
    meetingId: string;
    meetingTitle: string;
    meetingDate: string;
    frictionScore: number;
    decisions: number;
    counterfactuals: number;
    tensions: number;
    silences: number;
  }>;
  findings: PremortemFinding[];
}

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;

export function frictionScore(c: PremortemCase): number {
  return c.counterfactuals.length * 2 + c.tensions.length * 2 + c.silences.length * 1.5
    + c.decisions.filter((d) => d.needsReview).length * 2 + Math.min(c.decisions.length, 4);
}

export function buildPremortemAudit(facts: PremortemFacts): PremortemAudit {
  const ranked = [...facts.cases].sort((a, b) => frictionScore(b) - frictionScore(a) || (b.meetingDate > a.meetingDate ? 1 : -1));
  const primary = ranked[0] ?? null;
  const findings: PremortemFinding[] = [];

  // 旧实现：只要窗口内有一场决策会，high_friction_decision 恒为 high（每次都有，等于没说）。
  // 现在：主会议分歧密度高于本工作区基线 P75、且基线足够，才允许 high；另两条阈值规则同样以此为前提。
  const cmp = primary ? compareWithBaseline(facts, primary) : null;
  const outlier = cmp?.verdict === 'outlier';
  if (primary && cmp) {
    const firstDec = primary.decisions[0]?.title ?? primary.meetingTitle;
    const relative = cmp.verdict === 'outlier'
      ? `，高于本工作区近 ${facts.windowWeeks} 周 75% 的决策会`
      : cmp.verdict === 'typical'
        ? `，在本工作区近 ${facts.windowWeeks} 周的决策会里属常见水平`
        : `（历史不足 ${PREMORTEM_BASELINE_MIN_WEEKS} 周或不足 ${PREMORTEM_BASELINE_MIN_MEETINGS} 场决策会，未与基线比较）`;
    findings.push({
      kind: 'high_friction_decision',
      severity: outlier ? 'high' : cmp.score > 0 ? 'medium' : 'low',
      text: `近 ${facts.windowWeeks} 周分歧密度最高的决策场是「${primary.meetingTitle}」（${primary.meetingDate}）${relative}：拍板 ${primary.decisions.length} 项决策（如「${firstDec.slice(0, 34)}」），同时伴随 ${primary.counterfactuals.length} 条被否方案、${primary.tensions.length} 处团队张力与 ${primary.silences.length} 条异常沉默。`,
      evidence: [{ meetingId: primary.meetingId, title: primary.meetingTitle, date: primary.meetingDate, note: firstDec }],
    });
  }

  const allCfs = ranked.flatMap((c) => c.counterfactuals.map((cf) => ({ ...cf, c })));
  if (allCfs.length > 0) {
    const topCfs = allCfs.slice(0, 3);
    findings.push({
      kind: 'counterfactual_shadow',
      severity: outlier && allCfs.length >= 5 ? 'high' : 'medium',
      text: `这批高风险决策共否掉了 ${allCfs.length} 条替代方案，包括${topCfs.map((x) => `「${x.rejectedPath.slice(0, 28)}」`).join('、')}——如果主方案受挫，哪一条其实才是更稳的后路？`,
      evidence: ranked.filter((c) => c.counterfactuals.length > 0).slice(0, 4).map((c) => ({
        meetingId: c.meetingId, title: c.meetingTitle, date: c.meetingDate, note: c.counterfactuals[0]?.rejectedPath,
      })),
    });
  }

  const silentEntries = ranked.flatMap((c) => c.silences.map((s) => ({ ...s, c })));
  if (silentEntries.length > 0) {
    const uniqueNames = [...new Set(silentEntries.map((s) => s.personName).filter(Boolean))];
    findings.push({
      kind: 'silent_stakeholders',
      severity: outlier && uniqueNames.length >= 2 ? 'high' : 'medium',
      text: `重大拍板现场有 ${uniqueNames.length} 位关键参会人出现异常沉默：${uniqueNames.slice(0, 5).join('、')}——他们是认同决定，还是把反对吞回去了？`,
      evidence: ranked.filter((c) => c.silences.length > 0).slice(0, 4).map((c) => ({
        meetingId: c.meetingId, title: c.meetingTitle, date: c.meetingDate, note: `沉默：${c.silences.map((s) => s.personName).join('、')}`,
      })),
    });
  }

  const fragile = ranked.flatMap((c) =>
    c.decisions
      .filter((d) => d.needsReview || (d.weakestAssumptionGrade && ['D', 'E', 'weak', 'unverified'].includes(d.weakestAssumptionGrade)))
      .map((d) => ({ d, c })),
  );
  if (fragile.length > 0) {
    findings.push({
      kind: 'weak_assumption_warning',
      severity: 'medium',
      text: `其中 ${fragile.length} 项决策依赖薄弱假设或已标待复核（例如「${fragile[0].d.title.slice(0, 34)}」），前提一旦松动将直接波及执行。`,
      evidence: [...new Map(fragile.map((x) => [x.c.meetingId, { meetingId: x.c.meetingId, title: x.c.meetingTitle, date: x.c.meetingDate, note: x.d.title }])).values()].slice(0, 4),
    });
  }

  // 统一门禁：high 必须带证据（与 boardroom/consistency.ts G-B10 一致）
  for (const f of findings) if (f.severity === 'high' && f.evidence.length === 0) f.severity = 'medium';
  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

  return {
    windowWeeks: facts.windowWeeks,
    target: primary ? {
      meetingId: primary.meetingId,
      meetingTitle: primary.meetingTitle,
      meetingDate: primary.meetingDate,
      decisionCount: primary.decisions.length,
      counterfactualCount: primary.counterfactuals.length,
      tensionCount: primary.tensions.length,
      silenceCount: primary.silences.length,
      silentPeople: [...new Set(primary.silences.map((s) => s.personName).filter(Boolean))],
      topDecisions: primary.decisions.slice(0, 3).map((d) => d.title),
    } : null,
    cases: ranked.map((c) => ({
      meetingId: c.meetingId,
      meetingTitle: c.meetingTitle,
      meetingDate: c.meetingDate,
      frictionScore: frictionScore(c),
      decisions: c.decisions.length,
      counterfactuals: c.counterfactuals.length,
      tensions: c.tensions.length,
      silences: c.silences.length,
    })),
    findings,
  };
}

export function parsePremortemLlm(text: string): PremortemLlmParsed | null {
  const i = text.indexOf('{');
  const j = text.lastIndexOf('}');
  if (i < 0 || j <= i) return null;
  try {
    const o = JSON.parse(text.slice(i, j + 1));
    const failureModes = (Array.isArray(o?.failureModes) ? o.failureModes : [])
      .filter((x: any) => typeof x?.title === 'string' && x.title.trim())
      .slice(0, 3)
      .map((x: any) => ({
        title: String(x.title).trim(),
        cause: String(x.cause ?? '').trim(),
        ...(typeof x.meetingId === 'string' && x.meetingId.trim() ? { meetingId: x.meetingId.trim() } : {}),
      }));
    const questions = (Array.isArray(o?.questions) ? o.questions : [])
      .filter((x: any) => typeof x?.q === 'string' && x.q.trim())
      .slice(0, 3)
      .map((x: any) => ({ q: String(x.q).trim(), finding: String(x.finding ?? '') }));
    return {
      headline: typeof o?.headline === 'string' ? o.headline.trim() : null,
      failureModes,
      strongerRejected: typeof o?.strongerRejected === 'string' && o.strongerRejected.trim() ? o.strongerRejected.trim() : null,
      questions,
    };
  } catch {
    return null;
  }
}

export function premortemMemberHash(facts: PremortemFacts): string {
  const canon = JSON.stringify({
    w: facts.windowWeeks,
    // 基线变化会改变严重度判定，必须触发重算
    b: facts.baseline
      ? [facts.baseline.spanWeeks, facts.baseline.items.map((i) => `${i.meetingId}:${i.score}`).sort()]
      : null,
    c: facts.cases.map((c) => ({
      m: c.meetingId,
      d: c.decisions.map((x) => x.id).sort(),
      cf: c.counterfactuals.map((x) => x.id).sort(),
      t: c.tensions.map((x) => x.id).sort(),
      s: c.silences.map((x) => x.personName).sort(),
    })).sort((a, b) => a.m.localeCompare(b.m)),
  });
  return createHash('sha256').update(canon).digest('hex');
}
