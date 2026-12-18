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
  const completeWithSystem = vi.fn(async (_system: string, _payload: string) =>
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
  expect(await f.run()).toMatchObject({ items: [], modelCalled: true });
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
it('无候选仍经过门禁并调用模型，仅采纳原文中存在的称呼', async () => {
  const text = '说话人1(00:00:01): 请陆老师说说。\n说话人2(00:00:02): 这次的排期由我负责。';
  const f = setup(text);
  const evidence = { refs: [1, 2], reason: '点名后回答', caveat: '可能代答' };
  f.completeWithSystem.mockResolvedValue(
    JSON.stringify({
      items: [],
      leads: [
        { ...evidence, name: '陆老师' },
        { ...evidence, name: '陆文清' },
        { ...evidence, name: '陆老师', refs: [1] },
        { ...evidence, name: '说话人2' },
      ],
    }),
  );
  const r = await f.run({ ...input, sourceVersion: sourceHash(text) });
  expect(f.completeWithSystem).toHaveBeenCalledOnce();
  expect(JSON.parse(f.completeWithSystem.mock.calls[0][1]).people).toEqual([]);
  expect(f.query.mock.calls.at(-1)?.[0]).toContain('kernel_egress_audit');
  expect(r).toMatchObject({ modelCalled: true, items: [], leads: [{ name: '陆老师' }] });
});
it('没有姓名可给出职责线索，无效引用不采纳', async () => {
  const text = '说话人2(00:00:02): 我来负责测试验收。';
  const f = setup(text);
  const role = { role: '测试验收负责人', reason: '主动承担验收', caveat: '限本次任务' };
  f.completeWithSystem.mockResolvedValue(
    JSON.stringify({
      items: [],
      leads: [
        { ...role, refs: [1] },
        { ...role, role: '总经理', refs: [999] },
      ],
    }),
  );
  expect(await f.run({ ...input, sourceVersion: sourceHash(text) })).toMatchObject({
    items: [],
    leads: [{ role: role.role }],
  });
});
it('无档案也能取到其他会议的分工记录', async () => {
  const text = '说话人2(00:00:02): 我来讲年度工单复盘。';
  const f = setup(text);
  f.query
    .mockResolvedValueOnce({ rows: [{ content: text, raw_label: '说话人2' }] })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({
      rows: [{ id: 'other', title: '例会', content: '请陆老师负责年度工单复盘。', speakers: {} }],
    });
  f.completeWithSystem.mockResolvedValue(
    JSON.stringify({
      items: [],
      leads: [{ name: '陆老师', refs: [1, 2], reason: '跨场分工吻合', caveat: '可能多人参与' }],
    }),
  );
  expect(await f.run({ ...input, sourceVersion: sourceHash(text) })).toMatchObject({
    items: [],
    leads: [{ name: '陆老师' }],
  });
});
it('拆行编号与正文配对，无法识别时给出可复核的原因和目标原话', async () => {
  const text = '说话人2(00:00:01):\n看得到。';
  const f = setup(text);
  f.completeWithSystem.mockResolvedValue(
    JSON.stringify({ items: [], assessment: '只回答投屏是否可见，缺少身份信息。' }),
  );
  const r = await f.run({ ...input, sourceVersion: sourceHash(text) });
  const { quotes } = JSON.parse(f.completeWithSystem.mock.calls[0][1]);
  expect(quotes.filter((q: any) => q.target)).toEqual([
    expect.objectContaining({ speaker: '说话人2', text: '看得到。' }),
  ]);
  expect(r).toMatchObject({
    outcome: 'insufficient',
    assessment: '只回答投屏是否可见，缺少身份信息。',
    examples: [{ line: 2, text: '看得到。' }],
  });
});
it('模型给出的建议未通过校验时说明原因', async () => {
  const f = setup();
  f.completeWithSystem.mockResolvedValue(
    JSON.stringify({ items: [{ candidate: 9, refs: [2], reason: '回答', caveat: '代答' }] }),
  );
  expect(await f.run()).toMatchObject({ outcome: 'filtered', items: [], leads: [] });
});
