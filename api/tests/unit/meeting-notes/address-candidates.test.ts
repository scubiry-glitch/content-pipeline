import { expect, it } from 'vitest';
import { addressSignals, matchAddress } from '../../../src/modules/meeting-notes/review/addressCandidates.js';
import { readIdentitySource } from '../../../src/modules/meeting-notes/review/identitySource.js';
import type { ProfileFact } from '../../../src/modules/meeting-notes/review/profileEvidence.js';

const content = [
  'Guest(00:01:12): 陈处长还在开会，数据申报的事您先说。',
  '主持(00:02:00): 我们是远方集团。',
  '主持(00:02:05): 那林总您看还需要什么？',
  '902-会议室(00:02:11): 我再检查材料。',
  '主持(00:03:01): 林总您看还有问题吗？',
  '902-会议室(00:03:03): 我没有其他问题了。',
  '主持(00:04:12): 好，谢谢陈处。',
  'Guest(00:04:13): 好的，别错过截止时间。',
].join('\n');
function find(name: string, label: string, text = content, state: ProfileFact['state'] = 'verified') {
  const doc = readIdentitySource(text);
  const signals = addressSignals(doc, label);
  const role = name === '陈兰';
  const fact: ProfileFact = {
    field: role ? '会议所载岗位或职责' : '单位',
    state,
    value: role ? '数据资源处副处长' : '远方集团',
    sources: [{ meetingId: 'past', title: '往期', date: '2026-03-01', excerpts: [{ line: 1, text: name }] }],
  };
  return matchAddress(signals, name, [fact], { id: 'now', date: '2026-04-01', title: '本场', doc });
}
it('重复称呼和应答需由另一场已核实的单位交叉印证', () => {
  expect(find('林云', '902-会议室')?.sources.map((s) => s.meetingId)).toEqual(['now', 'past']);
  expect(find('林云', '902-会议室', content.replace('远方集团', '其他企业'))).toBeUndefined();
  expect(find('林云', '902-会议室', content.replace('那林总', '那王总'))).toBeUndefined();
  expect(find('林云', '902-会议室', content, 'needs_review')).toBeUndefined();
});
it('同一账号先称某人不在，后来被点名并回答，仅建议登记出席', () => {
  const hit = find('陈兰', 'Guest');
  expect(hit?.attendanceOnly).toBe(true);
  expect(hit?.sources[0].excerpts.map((e) => e.line)).toEqual([1, 7, 8]);
  expect(hit?.reasons.join('')).toContain('00:04:13');
  expect(find('陈兰', 'Guest', content.replace('谢谢陈处', '回头问陈处'))).toBeUndefined();
  expect(find('陈兰', 'Guest', content.replace('数据申报', '工作安排'))).toBeUndefined();
  expect(find('陈兰', 'Guest', content.replace('好的，', '陈处还没来，'))).toBeUndefined();
});
