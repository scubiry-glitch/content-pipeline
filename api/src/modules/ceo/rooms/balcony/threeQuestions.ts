// Balcony · 三个问题（CEO 房间标志 AI 功能 P5-6，见 03-architecture/ADR/006-ceo-rooms-redesign-2026-12-08.md）
//
// 核心问题：基于你近期的发言、沉默、反复重提的问题与自我承诺，只问你 3 个苏格拉底式问题，不给答案。
// 本文件只放纯函数：重提问题去重、确定性自我观察、模型输出解析、输入指纹。查库与 1 次模型调用在 threeQuestionsRun.ts。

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

export interface ThreeQuestionsFacts {
  windowDays: number;
  ownerName: string;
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
    samples: SelfCommitmentSample[];
  };
}

export interface BalconyEvidence {
  meetingId: string;
  title: string;
  date: string;
  note?: string;
}

export interface BalconyObservation {
  kind: 'chronic_re_raised' | 'personal_silence' | 'self_commitment_load';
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
  totals: {
    meetingsSpoken: number;
    silenceEvents: number;
    chronicQuestions: number;
    selfOpen: number;
    selfLate: number;
  };
  observations: BalconyObservation[];
  reRaisedTop: ReRaisedQuestion[];
}

export interface ThreeQuestionsLlmParsed {
  headline: string | null;
  questions: SocraticQuestion[];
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

  if (facts.selfCommitments.open > 0) {
    observations.push({
      kind: 'self_commitment_load',
      text: `${facts.ownerName} 名下当前挂着 ${facts.selfCommitments.open} 条在途承诺（${facts.selfCommitments.late} 条逾期、${facts.selfCommitments.noDue} 条无死线，仅 ${facts.selfCommitments.done} 条已完成）。`,
      evidence: facts.selfCommitments.samples
        .filter((s) => s.meetingId)
        .slice(0, 4)
        .map((s) => ({ meetingId: s.meetingId!, title: s.meetingTitle, date: s.date, note: s.text.slice(0, 60) })),
    });
  }

  return {
    windowDays: facts.windowDays,
    ownerName: facts.ownerName,
    totals: {
      meetingsSpoken: facts.speech.meetingsSpoken,
      silenceEvents: facts.silences.length,
      chronicQuestions: reRaised.length,
      selfOpen: facts.selfCommitments.open,
      selfLate: facts.selfCommitments.late,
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

export function threeQuestionsMemberHash(facts: ThreeQuestionsFacts): string {
  const canon = JSON.stringify({
    w: facts.windowDays,
    o: facts.ownerName,
    sp: facts.speech.meetingsSpoken,
    si: facts.silences.map((s) => s.meetingId).sort(),
    q: dedupeReRaisedQuestions(facts.reRaisedQuestions).slice(0, 12).map((q) => `${q.text}:${q.timesRaised}`).sort(),
    sc: `${facts.selfCommitments.open}:${facts.selfCommitments.late}:${facts.selfCommitments.done}`,
  });
  return createHash('sha256').update(canon).digest('hex');
}
