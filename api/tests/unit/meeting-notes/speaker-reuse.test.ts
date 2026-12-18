import { it, expect, vi } from 'vitest';
import { confirmedMatches } from '../../../src/modules/meeting-notes/review/speakerReuse.js';
import { readIdentitySource } from '../../../src/modules/meeting-notes/review/identitySource.js';
const room = '802-海湾',
  one = room + '-视频中发言人-01',
  two = room + '-视频中发言人-02';
const current = readIdentitySource(
  [
    'LinMing(00:00:01): 周总，人齐了。',
    room + '(00:00:03): 好的，那我们开始。',
    '合作方(00:00:05): 周总，您怎么看？',
    one + '(00:00:06): 我们先调一下流程。',
    '合作方(00:00:07): 周总，方案如何？',
    one + '(00:00:08): 先试一周。',
    two + '(00:00:10): 明白。',
    '说话人1(00:00:14): 好的。',
  ].join('\n'),
);
const history = {
  id: 'previous',
  title: '前次会议',
  date: '2026-01-01',
  same_day: true,
  content: [
    'linming(00:00:01): 周总，人齐了。',
    room + '(00:00:02): 许总，我们开始。',
    one + '(00:00:04): 我先演示一下。',
    two + '(00:00:06): 接下来谈预算。',
    '说话人1(00:00:07): 好的。',
  ].join('\n'),
  bindings: [
    ['linming', 'a', '林明'],
    [room, 'b', '小周'],
    [one, 'c', '许晴'],
    [two, 'b', '小周'],
    ['说话人1', 'd', '郝明'],
  ].map(([label, id, name]) => ({ label, id, name, aliases: [] })),
};
async function run(rows = [history], doc = current) {
  const query = vi.fn(async (_sql: string, _args: any[]) => ({ rows }));
  const result = await confirmedMatches({ query }, 'w', 'now', doc, ['LinMing', room, one, two, '说话人1']);
  return { result, query };
}
it('同账号在不同会议复用且保留出处，同一房间换编号按重复称呼对照', async () => {
  const { result, query } = await run();
  expect(result.get('LinMing')?.candidate.person.canonicalName).toBe('林明');
  expect(result.get(one)?.candidate.person.canonicalName).toBe('小周');
  expect(result.get(room)?.candidate.person.canonicalName).toBe('小周');
  expect(result.get(one)?.candidate.sources.map((s) => s.meetingId)).toEqual(['now', 'previous']);
  expect(result.has(two)).toBe(false);
  expect(result.has('说话人1')).toBe(false);
  const [sql, args] = query.mock.calls[0];
  expect(args.slice(0, 2)).toEqual(['w', 'now']);
  for (const term of [
    'workspace_id',
    'attendance_review',
    'sourceHash',
    'nameRepairReview,proof,target',
    'nameRepairReview,sourceHash',
    'confirmed_person_id',
    'is_deleted',
  ])
    expect(sql).toContain(term);
});
it('不同日期不沿用房间身份，个人账号有冲突时不选最近一次', async () => {
  const { result } = await run([{ ...history, same_day: false }]);
  expect(result.has(one)).toBe(false);
  expect(result.has('LinMing')).toBe(true);
  const other = { ...history, id: 'second', bindings: [{ label: 'LinMing', id: 'z', name: '林铭', aliases: [] }] };
  expect((await run([history, other])).result.has('LinMing')).toBe(false);
});
it('缺少共同个人账号、本人第三人称提及或没有真实发言，不推荐', async () => {
  const { result } = await run(
    [history],
    readIdentitySource('另一个人(00:00:01): 周总，您怎么看？\n' + one + '(00:00:02): 我请小周确认。'),
  );
  expect(result.size).toBe(0);
  const doc = readIdentitySource('LinMing(00:00:01): 我请林明确认。');
  expect((await run([history], doc)).result.size).toBe(0);
});
