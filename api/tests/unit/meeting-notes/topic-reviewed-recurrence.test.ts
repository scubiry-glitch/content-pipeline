import { describe, expect, it, vi } from 'vitest';
import { getMeetingTopicBriefs } from '../../../src/modules/meeting-notes/l3/topicBriefService.js';

const ws = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const first = '11111111-1111-4111-8111-111111111111';
const later = '22222222-2222-4222-8222-222222222222';
const quote = '本场继续讨论两种交付方式。';
const evidence = [{ turn: 2, quote }, { turn: 1, quote }, { turn: 999, quote }, { turn: 2, quote: '推测出的其他原因。' }];

async function read(meeting: string, status: string | null, disposition: string | null, access?: 'workspace' | 'share') {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('FROM v_mn_meeting m')) return { rows: [{ id: meeting, title: '进度讨论', content: '甲方：确认发言人。\n乙方：' + quote }] };
    if (sql.includes('FROM v_question_ledger v')) return { rows: [{
      id: 'q', text: '选择哪种交付方式', status: 'open', first_meeting: first, last_meeting: later,
      anchor_run_meeting: first, anchor_turns: [1], owner_name: '甲方', source: 'staged',
      reviewed_status: status, reviewed_disposition: disposition, reviewed_evidence: evidence,
    }] };
    return { rows: [] };
  });
  return getMeetingTopicBriefs({query} as any, ws, meeting, access);
}

describe('复核过的跨会议问题', () => {
  it('分享只保留本场原件的问题和引文，不泄露其他会议或后续会议指针', async () => {
    const firstShare = await read(first, 'active', 'followup', 'share');
    expect(firstShare?.topics.flatMap(t => t.openQuestions)).toHaveLength(1);
    expect(JSON.stringify(firstShare)).not.toContain(later);
    const laterShare = await read(later, 'active', 'followup', 'share');
    expect(laterShare?.topics.flatMap(t => t.openQuestions)).toHaveLength(0);
    expect(JSON.stringify(laterShare)).not.toContain(first);
  });
  it.each(['wrong', 'context'])('已撤回且核为 %s 的收起整条后场问题，首提页仍可读', async disposition => {
    const secondary = await read(later, 'retracted', disposition);
    expect(secondary?.aggregationComplete).toBe(true);
    expect(secondary?.topics.flatMap(t => t.openQuestions)).toHaveLength(0);
    expect((await read(first, 'retracted', disposition))?.topics.flatMap(t => t.openQuestions)).toHaveLength(1);
  });
  it('后场依据逐句对到本场原文，原问题的发言轮次及负责人归属保留', async () => {
    const laterView = await read(later, 'active', 'followup', 'workspace');
    const card = laterView?.topics[0];
    expect(card?.openQuestions[0]).toMatchObject({
      meetingId: first, anchors: [1], ownerName: '甲方', followUp: { meetingId: later, evidence: [{ turn: 2, quote }] },
    });
    expect(card?.anchors).toEqual([2]);
    expect(card?.stances[0].openQuestions[0].anchors).toEqual([]);
    expect(laterView?.sourceExcerpts?.[2]).toContain(quote);
    expect((await read(first, 'active', 'followup', 'workspace'))?.topics[0].openQuestions[0]).not.toHaveProperty('followUp');
    expect((await read(later, 'active', 'followup'))?.topics[0].openQuestions[0]).not.toHaveProperty('followUp');
  });
  it.each([[null, null], ['active', 'wrong'], ['proposed', 'context'], ['retracted', null], ['rejected', 'wrong']])(
    '既有记录 %s / %s 无符合条件的复核，保留历史问题', async (state, disposition) => {
      expect((await read(later, state, disposition))?.topics.flatMap(t => t.openQuestions)).toHaveLength(1);
    },
  );
});
