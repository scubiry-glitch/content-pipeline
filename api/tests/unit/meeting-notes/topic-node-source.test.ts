import { describe, expect, it } from 'vitest';
import { getMeetingTopicBriefs } from '../../../src/modules/meeting-notes/l3/topicBriefService.js';

const meeting = '11111111-1111-4111-8111-111111111111';
const workspace = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const other = '22222222-2222-4222-8222-222222222222';
const first = '建议周五前完成统计';
const second = '预算由财务另行核定';
const passage = '我们今天分两步。' + first + '。' + second + '。';
async function query(sql: string) {
  if (sql.includes('FROM v_mn_meeting m')) return {rows: [{id: meeting, content: '甲方：会前沟通。\n乙方：' + passage}]};
  if (sql.includes('FROM v_risk_heat v')) return {rows: [
    {id: 'ab111', text: '进度核对', first_meeting: meeting, source_quote: first, anchor_turns: [2]},
    {id: 'ab112', text: '费用上限', first_meeting: meeting, source_quote: second, anchor_turns: [2]},
    {id: 'ab113', text: '外部行程', first_meeting: meeting, source_quote: first + second, anchor_turns: [2]},
  ]};
  if (sql.includes('FROM v_commitment_ledger v')) return {rows: [{
    id: 'c1', text: '协调安排', meeting_id: meeting, state: 'on_track', anchor_turns: [2],
    evidence_refs: [{turn: 2, quote: first}, {turn: 2, quote: first}, {turn: 1, quote: second}, null],
  }]};
  if (sql.includes('FROM v_question_ledger v')) return {rows: [{
    id: 'q1', text: '询问参加人数', source: 'staged', first_meeting: other, last_meeting: meeting, anchor_run_meeting: other,
    source_quote: second, anchor_turns: [2],
  }]};
  return {rows: []};
}
describe('同一发言内按议题节点取引文', () => {
  it('区分同轮的不同节点，拒收跨场或拼接引文', async () => {
    const result = await getMeetingTopicBriefs({query} as any, workspace, meeting, 'workspace');
    const fromRisk = (id: string) => result?.topics.find(t => t.risks.some(r => r.id === id))?.sourceEvidence;
    expect(fromRisk('ab111')).toEqual([{node: 'risk:ab111', turn: 2, quote: first}]);
    expect(fromRisk('ab112')).toEqual([{node: 'risk:ab112', turn: 2, quote: second}]);
    expect(fromRisk('ab113')).toEqual([]);
    const all = result?.topics.flatMap(t => t.sourceEvidence ?? []);
    expect(all?.filter(e => e.node.startsWith('commitment:'))).toEqual([{node: 'commitment:c1', turn: 2, quote: first}]);
    expect(all?.some(e => e.node === 'question:q1')).toBe(false);
    expect(result?.sourceTurnPreviews?.[2]).toContain(passage);
    expect(Object.keys(result?.sourceTurnPreviews ?? {})).toEqual(['2']);
  });
  it('无正文读取权限时不返回节点引文或段落', async () => {
    const result = await getMeetingTopicBriefs({query} as any, workspace, meeting);
    expect(result?.topics.every(t => t.sourceEvidence === undefined)).toBe(true);
    expect(result?.sourceTurnPreviews).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(first);
  });
});
