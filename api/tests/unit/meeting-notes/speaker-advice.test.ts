import { expect, it, vi } from 'vitest';
import { adviseSpeaker } from '../../../src/modules/meeting-notes/review/speakerAdvice.js';
import { sourceHash } from '../../../src/modules/meeting-notes/review/identitySource.js';

const content = '说话人1(00:00:01): 请小林说说报表。\n说话人2(00:00:03): 我负责季度报表的复核。';
const input = {
  workspaceId: 'w',
  actor: 'user',
  meetingId: 'm',
  participantId: 'p',
  sourceVersion: sourceHash(content),
  confirmed: true,
};
function setup(contentText = content, label = '说话人2') {
  const query = vi.fn(async (sql: string, args: any[]) => {
    expect(args[0]).toBe('w');
    if (sql.includes('kernel_egress_audit')) return { rows: [{ id: 'audit' }] };
    if (sql.includes('mn_meeting_participants') && sql.includes("status='pending'"))
      return { rows: [{ content: contentText, raw_label: label }] };
    if (sql.includes('FROM mn_people')) return { rows: [{ id: 'a', canonical_name: '林明', aliases: ['小林'] }] };
    return { rows: [{ id: 'other', title: '财务例会', content: '小林负责季度报表的复核。', speakers: {} }] };
  });
  const completeWithSystem = vi.fn(async () =>
    JSON.stringify({
      items: [
        { candidate: 0, refs: [1, 2], reason: '点名后回应', caveat: '可能代答' },
        { candidate: 0, refs: [2], reason: '重复', caveat: '重复' },
        { candidate: 42, refs: [1], reason: '虚构', caveat: '无' },
      ],
    }),
  );
  return {
    query,
    completeWithSystem,
    run: (opts = input) => adviseSpeaker({ db: { query }, llm: { completeWithSystem } }, opts),
  };
}
it('要求确认和匹配的原稿版本，拒绝时不调用模型', async () => {
  const f = setup();
  await expect(f.run({ ...input, confirmed: false })).rejects.toThrow();
  await expect(f.run({ ...input, sourceVersion: 'old' })).rejects.toThrow();
  expect(f.completeWithSystem).not.toHaveBeenCalled();
});
it('核验候选与引文，去重，先审计再调用且不绑定', async () => {
  const f = setup();
  const { items: result } = await f.run();
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ person: { id: 'a', canonicalName: '林明' }, caveat: '可能代答' });
  expect(result[0].quotes[1].text).toContain('季度报表');
  expect(f.query.mock.calls.at(-1)?.[0]).toContain('kernel_egress_audit');
  expect(f.query.mock.invocationCallOrder.at(-1)).toBeLessThan(f.completeWithSystem.mock.invocationCallOrder[0]);
  expect(f.query.mock.calls.some(([sql]) => /UPDATE|DELETE/.test(sql))).toBe(false);
});
it('拒绝没有目标发言证据的结果', async () => {
  const f = setup();
  f.completeWithSystem.mockResolvedValue(
    JSON.stringify({ items: [{ candidate: 0, refs: [1, 999], reason: '提及', caveat: '无' }] }),
  );
  expect(await f.run()).toEqual({ items: [], modelCalled: true });
});

it.each([
  ['**说话人 1 00:01:22**\n小林负责季度报表的复核。', '说话人 1'],
  ['甲(别名)-视频中发言人-08(00:11:24):\n小林负责季度报表的复核。', '甲(别名)-视频中发言人-08'],
  ['湖畔：小林负责季度报表的复核。', '湖畔'],
])('识别分行和复合标签 %s', async (text, label) => {
  const f = setup(text, label);
  await f.run({ ...input, sourceVersion: sourceHash(text) });
  expect(f.completeWithSystem).toHaveBeenCalledOnce();
});
it('跨场引用分工记录时用档案别名定位候选', async () => {
  const text = '说话人2(00:00:03): 我来讲讲季度报表的复核。';
  const f = setup(text);
  f.completeWithSystem.mockResolvedValue(
    JSON.stringify({ items: [{ candidate: 0, refs: [1, 2], reason: '分工相符', caveat: '可能代答' }] }),
  );
  const { items: result } = await f.run({ ...input, sourceVersion: sourceHash(text) });
  expect(result[0].quotes[1]).toMatchObject({ title: '财务例会', text: '小林负责季度报表的复核。' });
});
it('无可核对的档案时明确报告未调用模型', async () => {
  const text = '说话人2(00:00:01): 好。';
  const f = setup(text);
  expect(await f.run({ ...input, sourceVersion: sourceHash(text) })).toEqual({ items: [], modelCalled: false });
  expect(f.completeWithSystem).not.toHaveBeenCalled();
});
