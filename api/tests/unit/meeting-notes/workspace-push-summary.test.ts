import { expect, it } from 'vitest';
import { buildMeetingPush } from '../../../src/modules/meeting-notes/notifications/transport.js';

const input = { meetingId: 'm', workspaceId: 'w', workspaceName: '工作区', title: '2026-12-11 上线评审（逐字稿）', publicBaseUrl: 'https://example.test' };
it('shows stored SCQA and distinguishes an unverified tension from an established disagreement', () => {
  const card = buildMeetingPush({ ...input, analysis: {
    summary: { tldr: '完成上线前的合规准备', scqa: { situation: '计划月底上线', complication: '协议范围待确认', question: '如何满足合规要求', answer: '先完善协议再核对数据传输' } },
    tension: [{ topic: '便利与实名核验', summary: '减少下单阻力与识别入住人之间的取舍', inferred: true }],
    content: 'never send the complete transcript',
  }, qualityGate: { checks: { tensions: { state: 'needs_review' } } } });
  const json = JSON.stringify(card);
  for (const text of ['计划月底上线', '协议范围待确认', '如何满足合规要求', '先完善协议再核对数据传输', '便利与实名核验', '待核对']) expect(json).toContain(text);
  const rows = card.card.body.elements.filter(e => e.tag === 'markdown' && typeof e.content === 'string' && /^\*\*[SCQA] · /u.test(e.content));
  expect(rows.map(row => (row.content as string).split('\n')[0])).toEqual([
    '**S · 背景**', '**C · 阻碍**', '**Q · 关键问题**', '**A · 回应**',
  ]);
  expect(json).not.toContain('column_set');
  expect(json).not.toContain('never send the complete transcript');
});
it('omits missing sections, limits long summaries and escapes mentions in model-generated text', () => {
  const json = JSON.stringify(buildMeetingPush({ ...input, analysis: { summary: { tldr: '<at id=all>大家</at>' + '长'.repeat(8000) }, tension: [null, {}, { topic: '线索', summary: { invalid: true } }] } }));
  expect(json).not.toContain('<at');
  expect(json).not.toContain('[object Object]');
  expect(json).not.toContain('SCQA');
  expect(json.length).toBeLessThan(4000);
});
