// Balcony · 三个问题（CEO 房间标志 AI 功能 P5-6，见 03-architecture/ADR/006-ceo-rooms-redesign-2026-12-08.md）
//
// 核心问题：基于你近期的发言、沉默、反复重提的问题、往周反思与自我承诺兑现，只问你 3 个苏格拉底式问题，不给答案。
// 本文件只放纯函数：重提问题去重、确定性自我观察、模型输出解析、口径校验、输入指纹。查库与模型调用在 threeQuestionsRun.ts。

import { createHash } from 'node:crypto';

export interface ReRaisedQuestion {
  id: string;
  text: string;
  timesRaised: number;
  status: string;
  meetingId: string | null;
  meetingTitle: string;
  date: string;
}

export interface PersonalSilenceItem {
  meetingId: string;
  meetingTitle: string;
  date: string;
  anomalyScore: number;
}

export interface SpeechSample {
  quote: string;
  meetingId: string;
  meetingTitle: string;
  date: string;
}

export interface SelfCommitmentSample {
  text: string;
  overdueDays: number;
  meetingId: string | null;
  meetingTitle: string;
  date: string;
}

export interface PriorReflectionItem {
  weekStart: string;
  question: string;
  userAnswer: string;
  mood: string | null;
}

export interface SelfPromiseProgress {
  kept: number;
  ongoing: number;
  broken: number;
  recentItems: Array<{
    weekStart: string;
    title: string;
    status: 'kept' | 'ongoing' | 'broken';
  }>;
}

export interface ThreeQuestionsFacts {
  windowDays: number;
  ownerName: string;
  ownerSource?: 'configured' | 'inferred' | 'none';
  speech: {
    meetingsSpoken: number;
    avgQuality: number | null;
    avgEntropy: number | null;
    samples: SpeechSample[];
  };
  silences: PersonalSilenceItem[];
  reRaisedQuestions: ReRaisedQuestion[];
  selfCommitments: {
    open: number;
    late: number;
    noDue: number;
    done: number;
    /** 窗口外历史在途条数（仅作说明，不混入窗口统计） */
    backlogOpen?: number;
    backlogNoDue?: number;
    /** 承诺状态长期未维护（如大量无截止日且几乎零闭环），不拿来质问用户 */
    statusUnmaintained?: boolean;
    samples: SelfCommitmentSample[];
  };
  /** 往周反思记录（用于下周问题承接上周回答） */
  previousReflections?: PriorReflectionItem[];
  /** 规划台自我承诺兑现进度（用于闭环追踪） */
  selfPromiseProgress?: SelfPromiseProgress;
}

export interface BalconyEvidence {
  meetingId: string;
  title: string;
  date: string;
  note?: string;
}

export interface BalconyObservation {
  kind: 'chronic_re_raised' | 'personal_silence' | 'self_commitment_load' | 'prior_reflection_loop';
  text: string;
  evidence: BalconyEvidence[];
}

export interface SocraticQuestion {
  label: string;
  question: string;
  anchor: string;
  meetingId?: string;
}

export interface ThreeQuestionsAudit {
  windowDays: number;
  ownerName: string;
  ownerSource?: 'configured' | 'inferred' | 'none';
  totals: {
    meetingsSpoken: number;
    silenceEvents: number;
    chronicQuestions: number;
    selfOpen: number;
    selfLate: number;
    backlogOpen?: number;
    statusUnmaintained?: boolean;
  };
  observations: BalconyObservation[];
  reRaisedTop: ReRaisedQuestion[];
}

export interface ThreeQuestionsLlmParsed {
  headline: string | null;
  questions: SocraticQuestion[];
}

/** 判断会议承诺账本状态是否长期未维护（避免拿未维护的历史积压数质问用户） */
export function isCommitmentLedgerUnmaintained(stats: {
  totalOpen: number;
  totalNoDue: number;
  totalDone: number;
}): boolean {
  const { totalOpen, totalNoDue, totalDone } = stats;
  if (totalOpen < 20) return false;
  const total = totalOpen + totalDone;
  const doneRatio = total > 0 ? totalDone / total : 0;
  const noDueRatio = totalOpen > 0 ? totalNoDue / totalOpen : 0;
  return doneRatio < 0.03 && noDueRatio >= 0.6;
}

/** 同一问题文本在账本中去重，保留最高重提次数 */
export function dedupeReRaisedQuestions(items: ReRaisedQuestion[]): ReRaisedQuestion[] {
  const map = new Map<string, ReRaisedQuestion>();
  for (const q of items) {
    const key = q.text.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!key) continue;
    const prev = map.get(key);
    if (!prev || q.timesRaised > prev.timesRaised) {
      map.set(key, q);
    }
  }
  return [...map.values()].sort((a, b) => b.timesRaised - a.timesRaised || (b.date > a.date ? 1 : -1));
}

export function buildThreeQuestionsAudit(facts: ThreeQuestionsFacts): ThreeQuestionsAudit {
  const reRaised = dedupeReRaisedQuestions(facts.reRaisedQuestions);
  const observations: BalconyObservation[] = [];

  if (reRaised.length > 0) {
    const top = reRaised.slice(0, 3);
    observations.push({
      kind: 'chronic_re_raised',
      text: `${reRaised.length} 个问题被反复重提仍悬而未决，最高重提 ${top[0].timesRaised} 次：${top.map((q) => `「${q.text.slice(0, 26)}」（${q.timesRaised} 次）`).join('、')}。`,
      evidence: top
        .filter((q) => q.meetingId)
        .map((q) => ({ meetingId: q.meetingId!, title: q.meetingTitle || '会议记录', date: q.date, note: q.text })),
    });
  }

  if (facts.silences.length > 0) {
    const top = facts.silences.slice(0, 4);
    observations.push({
      kind: 'personal_silence',
      text: `近 ${facts.windowDays} 天你在 ${facts.speech.meetingsSpoken} 场会上有发言记录，同时在 ${facts.silences.length} 场关键讨论里出现异常沉默（例如 ${top[0].date}「${top[0].meetingTitle.slice(0, 24)}」）。`,
      evidence: top.map((s) => ({ meetingId: s.meetingId, title: s.meetingTitle, date: s.date })),
    });
  }

  if (facts.selfCommitments.open > 0 || (facts.selfCommitments.backlogOpen ?? 0) > 0) {
    const unmaintained = facts.selfCommitments.statusUnmaintained === true;
    const backlog = facts.selfCommitments.backlogOpen ?? 0;
    let text: string;
    if (unmaintained) {
      const winPart =
        facts.selfCommitments.open > 0
          ? `${facts.ownerName} 近 ${facts.windowDays} 天新增 ${facts.selfCommitments.open} 条会议承诺（${facts.selfCommitments.late} 条逾期、${facts.selfCommitments.noDue} 条无截止日）`
          : `${facts.ownerName} 近 ${facts.windowDays} 天无新增在途会议承诺`;
      text = `${winPart}；账本中另有 ${backlog > 0 ? backlog : facts.selfCommitments.open} 条状态长期未维护（多无截止日），不计入兑现评价。`;
    } else {
      text = `${facts.ownerName} 近 ${facts.windowDays} 天挂着 ${facts.selfCommitments.open} 条在途承诺（${facts.selfCommitments.late} 条逾期、${facts.selfCommitments.noDue} 条无死线，已完成 ${facts.selfCommitments.done} 条）。`;
    }
    observations.push({
      kind: 'self_commitment_load',
      text,
      evidence: facts.selfCommitments.samples
        .filter((s) => s.meetingId)
        .slice(0, 4)
        .map((s) => ({ meetingId: s.meetingId!, title: s.meetingTitle, date: s.date, note: s.text.slice(0, 60) })),
    });
  }

  const lastRef = facts.previousReflections?.[0];
  const sp = facts.selfPromiseProgress;
  if (lastRef || (sp && sp.kept + sp.ongoing + sp.broken > 0)) {
    const parts: string[] = [];
    if (lastRef) {
      parts.push(`上次反思（${lastRef.weekStart} 周）写下：「${lastRef.userAnswer.slice(0, 48)}」`);
    }
    if (sp && sp.kept + sp.ongoing + sp.broken > 0) {
      parts.push(`近 4 周规划台自我承诺：已兑现 ${sp.kept} 项、进行中 ${sp.ongoing} 项、未兑现 ${sp.broken} 项`);
    }
    observations.push({
      kind: 'prior_reflection_loop',
      text: `${parts.join('；')}。`,
      evidence: [],
    });
  }

  return {
    windowDays: facts.windowDays,
    ownerName: facts.ownerName,
    ...(facts.ownerSource ? { ownerSource: facts.ownerSource } : {}),
    totals: {
      meetingsSpoken: facts.speech.meetingsSpoken,
      silenceEvents: facts.silences.length,
      chronicQuestions: reRaised.length,
      selfOpen: facts.selfCommitments.open,
      selfLate: facts.selfCommitments.late,
      ...(facts.selfCommitments.backlogOpen != null ? { backlogOpen: facts.selfCommitments.backlogOpen } : {}),
      ...(facts.selfCommitments.statusUnmaintained != null
        ? { statusUnmaintained: facts.selfCommitments.statusUnmaintained }
        : {}),
    },
    observations,
    reRaisedTop: reRaised.slice(0, 6),
  };
}

export function parseThreeQuestionsLlm(text: string): ThreeQuestionsLlmParsed | null {
  const i = text.indexOf('{');
  const j = text.lastIndexOf('}');
  if (i < 0 || j <= i) return null;
  try {
    const o = JSON.parse(text.slice(i, j + 1));
    const qs = (Array.isArray(o?.questions) ? o.questions : [])
      .filter((x: any) => typeof x?.question === 'string' && x.question.trim())
      .slice(0, 3)
      .map((x: any, idx: number) => ({
        label: String(x.label ?? `问题 ${idx + 1}`).trim(),
        question: String(x.question).trim(),
        anchor: String(x.anchor ?? '').trim(),
        ...(typeof x.meetingId === 'string' && x.meetingId.trim() ? { meetingId: x.meetingId.trim() } : {}),
      }));
    return {
      headline: typeof o?.headline === 'string' ? o.headline.trim() : null,
      questions: qs,
    };
  } catch {
    return null;
  }
}

/**
 * 确定性口径校验（对标罗盘漂移告警硬证据校验）：
 * 确保标题、问题与锚点里的数字和统计口径一致，不把"场次"说成"说话次数"，不把未维护的历史承诺当成近 30 天未兑现量。
 */
/** 输入 JSON 里的英文字段名 / 状态值，不应出现在给 CEO 看的文字里（P6.16） */
export const FIELD_NAME_RE = /\b(?:selfPromiseProgress|previousReflections|selfCommitments|reRaisedQuestions|meetingsSpoken|anomalyScore|anomaly|timesRaised|raised|statusUnmaintained|windowDays|kept|ongoing|broken)\b/i;

export function validateThreeQuestionsOutput(
  parsed: ThreeQuestionsLlmParsed,
  facts: ThreeQuestionsFacts,
): string[] {
  const errors: string[] = [];
  const segments: Array<{ where: string; text: string }> = [];
  if (parsed.headline) segments.push({ where: 'headline', text: parsed.headline });
  parsed.questions.forEach((q, idx) => {
    segments.push({ where: `questions[${idx}].question`, text: q.question });
    if (q.anchor) segments.push({ where: `questions[${idx}].anchor`, text: q.anchor });
  });

  const windowCommitmentMax = facts.selfCommitments.open + facts.selfCommitments.done;
  const backlog = facts.selfCommitments.backlogOpen ?? 0;

  for (const seg of segments) {
    const t = seg.text;

    // 0. P6.16：不许把输入的英文字段名原样抄进给 CEO 看的文字
    const leaked = t.match(FIELD_NAME_RE);
    if (leaked) {
      errors.push(`${seg.where} 出现字段名「${leaked[0]}」：请用中文说法（如「近 4 周自我承诺」「异常分」「重提 N 次」）`);
    }

    // 1. 禁止把"在 N 场会上有发言"写成"说了 N 次话"或"发言 N 次"
    if (/(说了|开口|讲了)\s*\d+\s*次话?/.test(t) || /发言\s*\d+\s*次/.test(t)) {
      errors.push(
        `${seg.where} 出现「说了/发言 X 次」误述：统计口径是「近 ${facts.windowDays} 天在 ${facts.speech.meetingsSpoken} 场会上有发言」，请改为「在 ${facts.speech.meetingsSpoken} 场会上有发言」`,
      );
    }

    // 2. 检验"在 X 场会上有发言 / 发言 X 场"中的数字是否与 meetingsSpoken 一致
    const spokenMatches = [...t.matchAll(/(?:在\s*(\d+)\s*场会[^，。；]*发言|发言[^，。；\d]*(\d+)\s*场)/g)];
    for (const m of spokenMatches) {
      const n = Number(m[1] ?? m[2]);
      if (Number.isFinite(n) && n !== facts.speech.meetingsSpoken) {
        errors.push(
          `${seg.where} 引用发言场次 ${n} 与真实值 ${facts.speech.meetingsSpoken} 不一致`,
        );
      }
    }

    // 3. 当承诺账本状态未维护时，严禁拿大额历史承诺数或"只完成 1 项"质问用户
    if (facts.selfCommitments.statusUnmaintained) {
      const commitNumMatches = [...t.matchAll(/(\d+)\s*(?:项|条|个)[^，。；]{0,12}(?:承诺|待办|事项)/g)];
      for (const m of commitNumMatches) {
        const n = Number(m[1]);
        if (
          Number.isFinite(n) &&
          (n === backlog || n === backlog + facts.selfCommitments.open || (n >= 50 && n > windowCommitmentMax))
        ) {
          errors.push(
            `${seg.where} 引用了未维护的历史承诺数 ${n}：账本状态长期未维护，严禁拿该数字质问用户`,
          );
        }
      }
      if (/(?:仅|只)(?:完成|兑现)(?:了)?\s*[01]\s*[项条个]/.test(t) && facts.selfCommitments.open >= 10) {
        errors.push(
          `${seg.where} 出现「只完成 0/1 项」质问：会议承诺账本状态未维护，不能将其解读为实际未完成`,
        );
      }
    }

    // 4. 检验"近 30 天 / 一个月 ... X 条/项承诺"不能超出窗口内承诺总数
    const winCommitRe = new RegExp(`(?:近\\s*${facts.windowDays}\\s*天|一个月)[^。；]{0,24}?(\\d+)\\s*(?:项|条)[^。；]{0,8}承诺`, 'g');
    for (const m of t.matchAll(winCommitRe)) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > windowCommitmentMax) {
        errors.push(
          `${seg.where} 把 ${n} 条承诺写成近 ${facts.windowDays} 天口径，但近 ${facts.windowDays} 天实际仅 ${windowCommitmentMax} 条（在途 ${facts.selfCommitments.open} + 已完成 ${facts.selfCommitments.done}）`,
        );
      }
    }
  }

  return [...new Set(errors)];
}

export function threeQuestionsMemberHash(facts: ThreeQuestionsFacts): string {
  const canon = JSON.stringify({
    w: facts.windowDays,
    o: facts.ownerName,
    sp: facts.speech.meetingsSpoken,
    si: facts.silences.map((s) => s.meetingId).sort(),
    q: dedupeReRaisedQuestions(facts.reRaisedQuestions).slice(0, 12).map((q) => `${q.text}:${q.timesRaised}`).sort(),
    sc: `${facts.selfCommitments.open}:${facts.selfCommitments.late}:${facts.selfCommitments.done}:${facts.selfCommitments.statusUnmaintained ? 1 : 0}`,
    pr: (facts.previousReflections ?? []).slice(0, 3).map((r) => `${r.weekStart}:${r.userAnswer.slice(0, 40)}`),
    pp: facts.selfPromiseProgress
      ? `${facts.selfPromiseProgress.kept}:${facts.selfPromiseProgress.ongoing}:${facts.selfPromiseProgress.broken}`
      : '',
  });
  return createHash('sha256').update(canon).digest('hex');
}
