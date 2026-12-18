import { expect, it } from 'vitest';
import { companionHints } from '../../../src/modules/meeting-notes/review/companionHints.js';
import { readIdentitySource } from '../../../src/modules/meeting-notes/review/identitySource.js';

function hints(text: string) {
  return companionHints(
    readIdentitySource('901-会议室(00:02:31):\n' + text + '\n其他人(00:02:41): 我跟小周在一起。'),
    '901-会议室',
  );
}
it('提取共同出席原话与时间，按发言标签隔离并去重', () => {
  expect(hints('大家好，我跟那个晓宁在一块了。我和晓宁在一起。')).toMatchObject([
    { name: '晓宁', time: '00:02:31', line: 2, text: expect.stringContaining('我跟那个晓宁在一块了') },
  ]);
  expect(hints('好的我们进来了，我跟小林也在一块。')[0]?.name).toBe('小林');
  expect(hints('我现在和李明在同一个会议室。')[0]?.name).toBe('李明');
});
it.each([
  '我跟他没在一块！',
  '我跟小林没在一起。',
  '昨天我跟小林在一块。',
  '我跟小林在一起做过项目。',
  '我和大家在一起。',
  '我跟那个团队在一起。',
  '我跟小林在一起吗？',
  '等会我和小林在一块。',
  '他说我跟小林在一起。',
  '我跟这个项目在一起。',
])('排除非本场证据 %s', (text) => {
  expect(hints(text)).toEqual([]);
});
