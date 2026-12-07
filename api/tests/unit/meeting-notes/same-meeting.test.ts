import { describe, expect, it } from 'vitest';
import {
  compareContent,
  detectSameMeetings,
  titleCore,
  type MeetingDoc,
} from '../../../src/modules/meeting-notes/dedupe/sameMeeting.js';

const body = (seed: string, n = 3000) => {
  // 生成可区分的中文文本：seed 决定字符序列
  const chars = '的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处理府研质';
  let s = '';
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  for (let i = 0; i < n; i++) { h = (Math.imul(h, 1103515245) + 12345) >>> 0; s += chars[(h >>> 16) % chars.length]; }
  return s;
};

const doc = (id: string, title: string, content: string, date: string): MeetingDoc => ({ id, title, content, meetingDate: date });

describe('titleCore', () => {
  it('去掉日期 / 时间戳前缀、转写 / 逐字稿 / 纪要等尾巴', () => {
    expect(titleCore('2026-11-26 100013-贵阳旅居产品内容规划与一月上线讨论')).toBe('贵阳旅居产品内容规划与一月上线讨论');
    expect(titleCore('2026-11-26 贵阳旅居产品内容规划与一月上线讨论-会议纪要')).toBe('贵阳旅居产品内容规划与一月上线讨论');
    expect(titleCore('20261113105921-转写_贵阳旅居例会-逐字稿文本-1')).toBe('贵阳旅居例会');
    expect(titleCore('20260824_智见系统指标沟通会_总结')).toBe('智见系统指标沟通会');
    expect(titleCore('2026-07-01 高端租赁产品规划讨论_上')).toBe('高端租赁产品规划讨论');
  });
});

describe('compareContent', () => {
  it('完全相同 → 包含度 1、Jaccard 1；无关 → 很低', () => {
    const a = body('a');
    expect(compareContent(a, a)).toMatchObject({ containment: 1, jaccard: 1 });
    expect(compareContent(a, body('b')).containment).toBeLessThan(0.6);
  });
});

describe('detectSameMeetings', () => {
  const full = body('full', 6000);

  it('重复导入（日期不同）、分段（上 / 下）、同日纪要 + 逐字稿 都归为同一场；规范会议取内容最长的', () => {
    const docs = [
      doc('orig', '20261113100656-转写_赵一濛(千丈松)的快速会议-逐字稿文本-1', full, '2026-11-13'),
      doc('reimport', '赵一濛(千丈松)的快速会议-逐字稿文本-1', full, '2026-12-06'),
      doc('part', '2026-11-13 某会_上', full.slice(0, 3000), '2026-12-20'),
      doc('tx', '2026-11-26 100013-贵阳旅居产品内容规划与一月上线讨论', body('tx', 8000), '2026-11-26'),
      doc('minutes', '2026-11-26 贵阳旅居产品内容规划与一月上线讨论-会议纪要', body('minutes', 1500), '2026-11-26'),
      doc('other', '2026-11-26 赵一濛(千丈松)的快速会议-逐字稿文本-1', body('other', 5000), '2026-11-26'),
    ];
    const res = detectSameMeetings(docs);
    const canon = Object.fromEntries(res.map((r) => [r.meetingId, r.canonicalMeetingId]));
    expect(canon).toEqual({ reimport: 'orig', part: 'orig', minutes: 'tx' });
    expect(res.find((r) => r.meetingId === 'reimport')!.reason).toBe('duplicate');
    expect(res.find((r) => r.meetingId === 'part')!.reason).toBe('contained');
    expect(res.find((r) => r.meetingId === 'minutes')!.reason).toBe('same_title_same_day');
  });

  it('同名的通用会议名（快速会议）不按标题归并；内容部分相似但日期相差多天不归并', () => {
    const mixed = body('x', 3000) + body('y', 3000);
    const docs = [
      doc('q1', '20261106084810-转写_赵一濛(千丈松)的快速会议-逐字稿文本-1', body('q1', 4000), '2026-11-06'),
      doc('q2', '20261106093736-转写_赵一濛(千丈松)的快速会议-逐字稿文本-1', body('q2', 4000), '2026-11-06'),
      doc('q3', '20261107093736-转写_赵一濛(千丈松)的快速会议-逐字稿文本-1', body('q3', 4000), '2026-11-07'),
      doc('m1', '会A', mixed, '2026-10-01'),
      doc('m2', '会B', body('x', 3000) + body('z', 3000), '2026-10-20'),
    ];
    expect(detectSameMeetings(docs)).toEqual([]);
  });

  it('同一录音（标题时间戳精确到秒相同）转写两次、文字差异大 → 同一场；时间戳不同不算', () => {
    const base = body('rec', 4000);
    const variant = base.slice(0, 2600) + body('asr', 1400);
    const docs = [
      doc('r1', '20261013095929-赵一濛(千丈松)的快速会议-逐字稿文本-1', base, '2026-10-13'),
      doc('r2', '20261013095929-转写_赵一濛(千丈松)的快速会议-逐字稿文本-1', variant, '2026-10-13'),
      doc('r3', '20261013103013-转写_赵一濛(千丈松)的快速会议-逐字稿文本-1', base.slice(0, 2600) + body('asr2', 1400), '2026-10-13'),
    ];
    const res = detectSameMeetings(docs);
    expect(res.find((r) => r.meetingId === 'r2')).toMatchObject({ canonicalMeetingId: 'r1', reason: 'same_recording' });
    expect(res.find((r) => r.meetingId === 'r3')).toBeUndefined();
  });

  it('太短的文档不参与内容比对', () => {
    const tiny = full.slice(0, 200);
    expect(detectSameMeetings([doc('a', '甲', full, '2026-11-01'), doc('b', '乙', tiny, '2026-11-20')])).toEqual([]);
  });
});
