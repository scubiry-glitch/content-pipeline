/**
 * 阳台 · 三个问题（CEO 房间标志 AI 功能 P5-6）
 * 覆盖：重提问题去重、确定性观察（含未维护承诺隔离与往周反思闭环）、口径校验
 */
import { describe, it, expect } from 'vitest';
import {
  dedupeReRaisedQuestions,
  buildThreeQuestionsAudit,
  parseThreeQuestionsLlm,
  threeQuestionsMemberHash,
  isCommitmentLedgerUnmaintained,
  validateThreeQuestionsOutput,
  type ThreeQuestionsFacts,
} from '../../../src/modules/ceo/rooms/balcony/threeQuestions.js';
import { roomOfAxis } from '../../../src/modules/ceo/l4/dirty.js';

const facts: ThreeQuestionsFacts = {
  windowDays: 30,
  ownerName: '赵一濛',
  ownerSource: 'configured',
  speech: {
    meetingsSpoken: 12,
    avgQuality: 0.82,
    avgEntropy: 0.61,
    samples: [{ quote: '先把贵阳跑通再说', meetingId: 'm1', meetingTitle: '贵阳例会', date: '2026-11-25' }],
  },
  silences: [{ meetingId: 'm2', meetingTitle: '风控评审', date: '2026-11-20', anomalyScore: 0.9 }],
  reRaisedQuestions: [
    { id: 'q1', text: '消费者心里到底觉得我在买什么', timesRaised: 7, status: 'chronic', meetingId: 'm1', meetingTitle: '贵阳例会', date: '2026-11-25' },
    { id: 'q2', text: '消费者心里到底觉得我在买什么', timesRaised: 5, status: 'chronic', meetingId: 'm3', meetingTitle: '产品会', date: '2026-11-10' },
    { id: 'q3', text: '发票/税问题最终用哪个主体解决?', timesRaised: 5, status: 'chronic', meetingId: 'm4', meetingTitle: '财税会', date: '2026-11-18' },
  ],
  selfCommitments: {
    open: 18,
    late: 3,
    noDue: 12,
    done: 0,
    backlogOpen: 493,
    backlogNoDue: 457,
    statusUnmaintained: true,
    samples: [{ text: '确认交易结构', overdueDays: 5, meetingId: 'm4', meetingTitle: '财税会', date: '2026-11-18' }],
  },
  previousReflections: [
    { weekStart: '2026-11-30', question: '贵阳旅居为什么没拍板？', userAnswer: '要先等商家定价模型出来', mood: 'clear' },
  ],
  selfPromiseProgress: {
    kept: 1,
    ongoing: 1,
    broken: 0,
    recentItems: [{ weekStart: '2026-11-30', title: '确认贵阳定价模型', status: 'kept' }],
  },
};

describe('Balcony · ThreeQuestions 纯函数', () => {
  it('按文本去重重提问题并保留最高重提次数', () => {
    const d = dedupeReRaisedQuestions(facts.reRaisedQuestions);
    expect(d).toHaveLength(2);
    expect(d[0].timesRaised).toBe(7);
  });

  it('识别长期未维护的承诺账本并在观察中隔离历史积压', () => {
    expect(isCommitmentLedgerUnmaintained({ totalOpen: 511, totalNoDue: 469, totalDone: 1 })).toBe(true);
    expect(isCommitmentLedgerUnmaintained({ totalOpen: 10, totalNoDue: 8, totalDone: 0 })).toBe(false);
    expect(isCommitmentLedgerUnmaintained({ totalOpen: 30, totalNoDue: 10, totalDone: 20 })).toBe(false);

    const audit = buildThreeQuestionsAudit(facts);
    expect(audit.observations.map((o) => o.kind)).toEqual([
      'chronic_re_raised',
      'personal_silence',
      'self_commitment_load',
      'prior_reflection_loop',
    ]);
    const commitObs = audit.observations.find((o) => o.kind === 'self_commitment_load')!;
    expect(commitObs.text).toContain('不计入兑现评价');
    expect(audit.totals).toMatchObject({ meetingsSpoken: 12, silenceEvents: 1, chronicQuestions: 2, selfOpen: 18, statusUnmaintained: true });
  });

  it('口径校验拦截「说了 12 次话」与「30天511项承诺只完成1项」等口径错误', () => {
    const bad = {
      headline: '一个月说了 12 次话，30天里 511 项承诺只完成 1 项',
      questions: [
        { label: '承诺', question: '511 项承诺只完成了 1 项，为什么不推进？', anchor: '在 20 场会上有发言' },
      ],
    };
    const errors = validateThreeQuestionsOutput(bad, facts);
    expect(errors.length).toBeGreaterThanOrEqual(3);
    expect(errors.some((e) => e.includes('说了/发言 X 次'))).toBe(true);
    expect(errors.some((e) => e.includes('511'))).toBe(true);
    expect(errors.some((e) => e.includes('发言场次 20'))).toBe(true);
  });

  it('口径准确的苏格拉底 3 问通过校验且指纹稳定、归属 balcony 房间', () => {
    const parsed = parseThreeQuestionsLlm(JSON.stringify({
      headline: '近 30 天你在 12 场会上有发言，但核心问题问了 7 次仍悬空',
      questions: [
        { label: '反复重提', question: '「消费者觉得自己在买什么」问了7次还没答，是你没想清，还是不想面对答案？', anchor: '重提 7 次', meetingId: 'm1' },
        { label: '上周的回答', question: '上周你说要等商家定价模型出来，现在模型出来了，你在等什么？', anchor: '2026-11-30 周反思' },
      ],
    }));
    expect(parsed?.questions).toHaveLength(2);
    expect(validateThreeQuestionsOutput(parsed!, facts)).toEqual([]);
    expect(threeQuestionsMemberHash(facts)).toBe(threeQuestionsMemberHash({ ...facts }));
    expect(roomOfAxis('balcony-three-questions')).toBe('balcony');
  });
});

describe('P6.16 · 阳台文字不出现英文字段名', () => {
  it('anchor 里抄了 selfPromiseProgress / anomalyScore / raised 会被拒收', () => {
    const parsed = parseThreeQuestionsLlm(JSON.stringify({
      headline: '近 30 天你在 12 场会上有发言',
      questions: [
        { label: '上周的回答', question: '这一周你做了什么来推翻它？', anchor: 'selfPromiseProgress 近 4 周：kept 0、ongoing 1' },
        { label: '沉默', question: '这次不说话，是在等答案吗？', anchor: 'anomalyScore 最高 80' },
        { label: '反复重提', question: '第 7 次还没答案，问题出在哪？', anchor: '「T+3」raised 6 次' },
      ],
    }));
    const errors = validateThreeQuestionsOutput(parsed!, facts);
    expect(errors.filter((e) => e.includes('字段名'))).toHaveLength(3);
  });
});
