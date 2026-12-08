/**
 * 阳台 · 三个问题（CEO 房间标志 AI 功能 P5-6）
 */
import { describe, it, expect } from 'vitest';
import {
  dedupeReRaisedQuestions,
  buildThreeQuestionsAudit,
  parseThreeQuestionsLlm,
  threeQuestionsMemberHash,
  type ThreeQuestionsFacts,
} from '../../../src/modules/ceo/rooms/balcony/threeQuestions.js';
import { roomOfAxis } from '../../../src/modules/ceo/l4/dirty.js';

const facts: ThreeQuestionsFacts = {
  windowDays: 30,
  ownerName: '赵一濛',
  speech: {
    meetingsSpoken: 24,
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
    open: 511, late: 25, noDue: 460, done: 1,
    samples: [{ text: '确认交易结构', overdueDays: 30, meetingId: 'm4', meetingTitle: '财税会', date: '2026-10-15' }],
  },
};

describe('Balcony · ThreeQuestions 纯函数', () => {
  it('按文本去重重提问题并保留最高重提次数', () => {
    const d = dedupeReRaisedQuestions(facts.reRaisedQuestions);
    expect(d).toHaveLength(2);
    expect(d[0].timesRaised).toBe(7);
  });

  it('构建重提问题、个人沉默与自我承诺负载 3 类确定性观察', () => {
    const audit = buildThreeQuestionsAudit(facts);
    expect(audit.observations.map((o) => o.kind)).toEqual(['chronic_re_raised', 'personal_silence', 'self_commitment_load']);
    expect(audit.totals).toMatchObject({ meetingsSpoken: 24, silenceEvents: 1, chronicQuestions: 2, selfOpen: 511 });
  });

  it('解析苏格拉底 3 问 JSON 且指纹稳定、归属 balcony 房间', () => {
    const parsed = parseThreeQuestionsLlm(JSON.stringify({
      headline: '问了7次的根本问题，为什么一直不给答案？',
      questions: [
        { label: '反复重提', question: '「消费者觉得自己在买什么」问了7次还没答，是你没想清，还是不想面对答案？', anchor: '重提 7 次', meetingId: 'm1' },
      ],
    }));
    expect(parsed?.questions).toHaveLength(1);
    expect(threeQuestionsMemberHash(facts)).toBe(threeQuestionsMemberHash({ ...facts }));
    expect(roomOfAxis('balcony-three-questions')).toBe('balcony');
  });
});
