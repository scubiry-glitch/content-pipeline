import { describe, expect, it, vi } from 'vitest';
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
  const propose = vi.fn(async (_system: string, _payload: string) =>
    JSON.stringify({
      items: [
        { candidate: 0, refs: [1, 2], reason: '点名后回应', caveat: '可能代答' },
        { candidate: 0, refs: [2], reason: '重复', caveat: '重复' },
        { candidate: 42, refs: [1], reason: '虚构', caveat: '无' },
      ],
    }),
  );
  const audit = vi.fn(async (payload: any) =>
    JSON.stringify({ keep: payload.proposals.map((p: any) => p.index), review: '核查完成' }),
  );
  const completeWithSystem = vi.fn(async (system: string, raw: string) => {
    const body = JSON.parse(raw);
    if (body.round === 1)
      return JSON.stringify({
        summary: '梳理业务流程',
        keywords: contentText.includes('排期') ? ['排期'] : ['季度报表'],
      });
    if (body.round === 3) return audit(body);
    return propose(system, raw);
  });
  return {
    query,
    propose,
    audit,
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
  const gates = f.query.mock.calls.flatMap(([sql], i) =>
    sql.includes('kernel_egress_audit') ? [f.query.mock.invocationCallOrder[i]] : [],
  );
  expect(gates).toHaveLength(3);
  gates.forEach((g, i) => expect(g).toBeLessThan(f.completeWithSystem.mock.invocationCallOrder[i]));
  expect(f.query.mock.calls.some(([sql]) => /UPDATE|DELETE/.test(sql))).toBe(false);
});
it('拒绝没有目标发言证据的结果', async () => {
  const f = setup();
  f.propose.mockResolvedValue(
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
  expect(f.completeWithSystem).toHaveBeenCalledTimes(3);
});
it('跨场引用分工记录时用档案别名定位候选', async () => {
  const text = '说话人2(00:00:03): 我来讲讲季度报表的复核。';
  const f = setup(text);
  f.propose.mockResolvedValue(
    JSON.stringify({ items: [{ candidate: 0, refs: [1, 2], reason: '分工相符', caveat: '可能代答' }] }),
  );
  const { items: result } = await f.run({ ...input, sourceVersion: sourceHash(text) });
  expect(result[0].quotes[1]).toMatchObject({ title: '财务例会', text: '小林负责季度报表的复核。' });
});
it('无候选仍经过门禁并调用模型，仅采纳原文中存在的称呼', async () => {
  const text = '说话人1(00:00:01): 请陆老师说说。\n说话人2(00:00:02): 这次的排期由我负责。';
  const f = setup(text);
  const evidence = { refs: [1, 2], reason: '点名后回答', caveat: '可能代答' };
  f.propose.mockResolvedValue(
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
  expect(f.completeWithSystem).toHaveBeenCalledTimes(3);
  expect(JSON.parse(f.completeWithSystem.mock.calls[1][1]).people).toEqual([]);
  expect(f.query.mock.calls.at(-1)?.[0]).toContain('kernel_egress_audit');
  expect(r).toMatchObject({ modelCalled: true, items: [], leads: [{ name: '陆老师' }] });
});
it('没有姓名可给出职责线索，无效引用不采纳', async () => {
  const text = '说话人2(00:00:02): 我来负责测试验收。';
  const f = setup(text);
  const role = { role: '测试验收负责人', reason: '主动承担验收', caveat: '限本次任务' };
  f.propose.mockResolvedValue(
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
    .mockResolvedValueOnce({ rows: [{ id: 'audit' }] })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({
      rows: [{ id: 'other', title: '例会', content: '请陆老师负责年度工单复盘。', speakers: {} }],
    });
  f.propose.mockResolvedValue(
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
  f.propose.mockResolvedValue(JSON.stringify({ items: [], assessment: '只回答投屏是否可见，缺少身份信息。' }));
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
  f.propose.mockResolvedValue(
    JSON.stringify({ items: [{ candidate: 9, refs: [2], reason: '回答', caveat: '代答' }] }),
  );
  expect(await f.run()).toMatchObject({ outcome: 'filtered', items: [], leads: [] });
});
it('首轮只看原稿，第二轮用关键词检索，末轮不能放行本人用第三人称指代的候选或其别名', async () => {
  const text =
    '说话人1(00:00:01): 谁负责审核？\n说话人2(00:00:02): 我负责流程复核。\n说话人2(00:00:04): 然后跟小林他们一起确认。';
  const f = setup(text);
  f.propose.mockResolvedValue(
    JSON.stringify({
      items: [{ candidate: 0, refs: [2, 3], reason: '参与流程', caveat: '可能是同事' }],
      leads: [{ name: '小林', refs: [3], reason: '提及', caveat: '可能代答' }],
    }),
  );
  const r = await f.run({ ...input, sourceVersion: sourceHash(text) });
  const calls = f.completeWithSystem.mock.calls.map((c) => JSON.parse(c[1]));
  expect(calls.map((x) => x.round)).toEqual([1, 2, 3]);
  expect(calls[0].people).toBeUndefined();
  expect(calls[0].quotes.every((q: any) => q.meeting === '本场')).toBe(true);
  expect(calls[1].profile.keywords).toEqual(['季度报表']);
  expect(calls[1].quotes.some((q: any) => q.meeting === '财务例会')).toBe(true);
  expect(calls[2].counterexamples[0].text).toContain('跟小林他们');
  expect(r).toMatchObject({ items: [], leads: [], rounds: { profile: '梳理业务流程', review: '核查完成' } });
});
it('第三轮仅能保留第二轮通过引文校验的建议', async () => {
  const f = setup();
  f.audit.mockResolvedValue(JSON.stringify({ keep: [98], review: '无法确认' }));
  expect(await f.run()).toMatchObject({ items: [], leads: [], outcome: 'filtered' });
});
it('后续外发审计失败，不能返回未经复核的结果', async () => {
  const f = setup();
  let gate = 0;
  const base = f.query.getMockImplementation()!;
  f.query.mockImplementation(async (sql, args) =>
    sql.includes('kernel_egress_audit') && ++gate === 3 ? { rows: [] } : base(sql, args),
  );
  await expect(f.run()).rejects.toThrow('外发审核未通过');
  expect(f.completeWithSystem).toHaveBeenCalledTimes(2);
});
it('无待审建议也扫描已知别名并保留第三人称原话', async () => {
  const text = '说话人2(00:00:02): 我们先梳理流程，再跟小林他们对接。';
  const f = setup(text);
  f.propose.mockResolvedValue(JSON.stringify({ items: [], leads: [] }));
  const result = await f.run({ ...input, sourceVersion: sourceHash(text) });
  expect(f.audit.mock.calls[0][0].counterexamples).toMatchObject([{ text: '我们先梳理流程，再跟小林他们对接。' }]);
  expect(result.rounds.counterexamples).toMatchObject([{ line: 1, text: '我们先梳理流程，再跟小林他们对接。' }]);
  expect(result.items).toEqual([]);
});
it('遇到另一个带括号的账号后不沿用前一发言人，保留经过第三轮核对的实操线索', async () => {
  const text = '说话人2(00:00:02):\n我扫了码，打不开。\n林明(小林)-视频中发言人-01(00:00:04):\n我投屏给你看。';
  const f = setup(text);
  f.completeWithSystem.mockResolvedValueOnce(
    JSON.stringify({ summary: '扫码操作', keywords: ['扫码'], activity: { role: '参与扫码测试', refs: [1] } }),
  );
  f.propose.mockResolvedValue(JSON.stringify({ items: [], leads: [] }));
  const result = await f.run({ ...input, sourceVersion: sourceHash(text) });
  const sent = JSON.parse(f.completeWithSystem.mock.calls[1][1]);
  expect(sent.quotes.filter((q: any) => q.target).map((q: any) => q.text)).toEqual(['我扫了码，打不开。']);
  expect(result.leads).toMatchObject([{ role: '参与扫码测试' }]);
});

it('长会保留点名后的短回答，按点名证据排序，首轮不引入档案', async () => {
  const text =
    '说话人1(00:00:01): 小林，核对过吗？\n说话人2(00:00:02): 差三笔。\n' +
    '说话人2(00:00:03): 好的。\n'.repeat(4) +
    '说话人2(00:00:05): 我负责跟张明他们复核数据。\n'.repeat(16);
  const f = setup(text);
  f.query
    .mockResolvedValueOnce({ rows: [{ raw_label: '说话人2', content: text }] })
    .mockResolvedValueOnce({ rows: [{ id: 'audit' }] })
    .mockResolvedValueOnce({
      rows: [
        { id: 'b', canonical_name: '张明', aliases: [] },
        { id: 'a', canonical_name: '林明', aliases: ['小林'] },
      ],
    });
  await f.run({ ...input, sourceVersion: sourceHash(text) });
  const data = JSON.parse(f.propose.mock.calls[0][1]);
  expect(data.quotes.some((q: any) => q.text.includes('差三笔'))).toBe(true);
  expect(data.people[0].name).toBe('林明');
});
it('同场其他已确认编号提供署名对照，第三轮可核对来源', async () => {
  const text = '说话人1(00:00:01): 我刚上传了东区数据。\n说话人2(00:00:02): 东区数据我上传了。';
  const f = setup(text);
  f.query.mockResolvedValueOnce({ rows: [{ raw_label: '说话人2', content: text, speakers: { 说话人1: 'a' } }] });
  await f.run({ ...input, sourceVersion: sourceHash(text) });
  expect(JSON.parse(f.propose.mock.calls[0][1]).quotes[0].confirmedSpeaker).toBe(0);
  expect(f.audit.mock.calls[0][0].proposals[0].quotes[0].confirmedName).toBe('林明');
});
it('本人将自己的结果与候选作比较时拦截同一人推断', async () => {
  const text = '说话人1(00:00:01): 请小林测试。\n说话人2(00:00:02): 我进来跟小林的一模一样。';
  expect((await setup(text).run({ ...input, sourceVersion: sourceHash(text) })).items).toEqual([]);
});
it('跨房间检索远处同一任务，不能沿用编号或当前标签的身份', async () => {
  const text =
    '甲室(00:00:01): 我上传了东区对账单。\n' +
    '主持(00:00:02): 好的。\n'.repeat(6) +
    '乙室(00:00:09): 东区对账单我重传了。';
  const f = setup(text, '乙室');
  f.query.mockResolvedValueOnce({
    rows: [{ raw_label: '乙室', content: text, speakers: { 甲室: 'a', 乙室: 'a' } }],
  });
  await f.run({ ...input, sourceVersion: sourceHash(text) });
  const data = JSON.parse(f.propose.mock.calls[0][1]);
  expect(data.quotes.find((q: any) => q.target).confirmedSpeaker).toBe(-1);
  expect(data.quotes.find((q: any) => q.speaker === '甲室')?.confirmedSpeaker).toBe(0);
});
it('中可信须明确提名和待核动作，保留双方原话的归属', async () => {
  const f = setup();
  f.audit.mockResolvedValue(
    JSON.stringify({
      keep: [],
      pending: [
        { index: 0, verify: '核对报表提交人' },
        { index: 98, verify: '越界' },
      ],
      review: '可能代答',
    }),
  );
  const r = await f.run();
  expect(r.items).toMatchObject([{ tier: 'medium', verify: '核对报表提交人', person: { canonicalName: '林明' } }]);
  const v = f.audit.mock.calls[0][0];
  expect(v.proposals[0].quotes).toMatchObject([
    { target: false, speaker: '说话人1' },
    { target: true, speaker: '说话人2' },
  ]);
  expect(v.quotes.every((q: any) => q.target)).toBe(true);
});
it('高可信实名与低可信职责分开展示', async () => {
  const f = setup();
  f.propose.mockResolvedValue(
    JSON.stringify({
      items: [{ candidate: 0, refs: [1, 2], reason: '点名回答', caveat: '代答' }],
      leads: [{ role: '复核报表', refs: [2], reason: '本人说明', caveat: '临时' }],
    }),
  );
  expect(await f.run()).toMatchObject({ items: [{ tier: 'high' }], leads: [{ tier: 'low' }] });
});
it('本人明确对比的档案不能降为待核', async () => {
  const text = '说话人1(00:00:01): 请小林测试。\n说话人2(00:00:02): 我进来跟小林的一模一样。';
  const f = setup(text);
  f.audit.mockResolvedValue(
    JSON.stringify({ keep: [], pending: [{ index: 0, verify: '核对测试人' }], review: '不确定' }),
  );
  expect((await f.run({ ...input, sourceVersion: sourceHash(text) })).items).toEqual([]);
});
it('不把他人的发言行当成本人的反证', async () => {
  const f = setup();
  f.audit.mockResolvedValue(
    JSON.stringify({ keep: [], conflicts: [{ index: 0, line: 1 }], review: '本人提到小林' }),
  );
  const r = await f.run();
  expect(r.rounds.review).not.toContain('本人提到小林');
  expect(r.items).toEqual([]);
});
it('不能把目标自己提到的名字当作本人，即便模型给高可信', async () => {
  const text = '说话人2(00:00:02): 等会小林你介绍一下权限管理。';
  const f = setup(text);
  f.propose.mockResolvedValue(
    JSON.stringify({ items: [{ candidate: 0, refs: [1], reason: '提到姓名', caveat: '待核' }] }),
  );
  expect((await f.run({ ...input, sourceVersion: sourceHash(text) })).items).toEqual([]);
});
it('只有一场历史分工且无点名时最多给中可信', async () => {
  const text = '说话人2(00:00:02): 我核对过季度报表了。';
  const f = setup(text);
  expect((await f.run({ ...input, sourceVersion: sourceHash(text) })).items).toMatchObject([
    { tier: 'medium', verify: expect.any(String) },
  ]);
});
import { speakerClues } from '../../../src/modules/meeting-notes/review/speakerClues.js';
import { readIdentitySource } from '../../../src/modules/meeting-notes/review/identitySource.js';
it('按原稿版本和来源编号回查已核出席，不把出席当作已确认发言', async () => {
  const text = '说话人2(00:00:03): 我在核对接口字段。';
  const doc = readIdentitySource(text);
  const row = {
    canonical_name: '林明',
    confirmed_person_id: 'a',
    source_id: 'p',
    evidence: { personId: 'a', sourceHash: doc.hash, lines: [1] },
  };
  expect(speakerClues(doc, '说话人2', 'p', [row])).toMatchObject([{ name: '林明', kind: 'attendance' }]);
  for (const other of [
    { source_id: 'q' },
    { confirmed_person_id: 'b' },
    { evidence: { ...row.evidence, sourceHash: 'old' } },
  ])
    expect(speakerClues(doc, '说话人2', 'p', [{ ...row, ...other }])).toEqual([]);
  const f = setup(text);
  f.query.mockResolvedValueOnce({ rows: [{ raw_label: '说话人2', content: text, attendance: [row] }] });
  f.propose.mockResolvedValue(JSON.stringify({ items: [], leads: [] }));
  const result = await f.run({ ...input, sourceVersion: doc.hash });
  expect(f.audit.mock.calls[0][0].proposals).toMatchObject([{ attendanceOnly: true }]);
  expect(result.items).toMatchObject([{ tier: 'medium' }]);
  const v = JSON.parse(f.propose.mock.calls[0][1]);
  expect(v.people[0]).toMatchObject({ name: '林明', attendanceOnly: true });
  expect(v.quotes[0].confirmedSpeaker).toBe(-1);
});
it('无档案也保留点名加实质应答，过滤附和与第三方转述', () => {
  const run = (call: string, reply: string) =>
    speakerClues(
      readIdentitySource('说话人1(00:00:01): ' + call + '\n说话人2(00:00:03): ' + reply),
      '说话人2',
      'p',
      [],
    );
  expect(run('好。刘平，那你训练到月中。', '我十五号交付。')).toMatchObject([
    { name: '刘平', kind: 'handoff', quotes: [{ line: 1 }, { line: 2 }] },
  ]);
  expect(run('刘平，那你训练到月中。', '好的。')).toEqual([]);
  expect(run('刘平他们月底交付。', '我十五号交付。')).toEqual([]);
});
it('当前编号喊对方发言，不因该段登记了出席就反推为本人', () => {
  const doc = readIdentitySource('说话人2(00:00:03): 那小林你先说。');
  expect(
    speakerClues(doc, '说话人2', 'p', [
      {
        canonical_name: '林明',
        aliases: ['小林'],
        confirmed_person_id: 'a',
        source_id: 'p',
        evidence: { personId: 'a', sourceHash: doc.hash, lines: [1] },
      },
    ]),
  ).toEqual([]);
});
it('档案之外的原文点名也提交终审，只能作为称呼', async () => {
  const text = '说话人1(00:00:01): 刘平，那你训练到月中。\n说话人2(00:00:03): 我十五号交付。';
  const f = setup(text);
  f.propose.mockResolvedValue(JSON.stringify({ items: [], leads: [] }));
  expect(await f.run({ ...input, sourceVersion: sourceHash(text) })).toMatchObject({
    items: [],
    leads: [{ tier: 'low', name: '刘平' }],
  });
});
describe('从互称与主持交接提取可核实的原话', () => {
  const lines = [
    '主持室(00:01:00): 许老师，你在吗？',
    '许小鱼(00:01:03): 在的，我等他们。',
    'Linchunfeng(00:01:05): 周总，我们人齐了。',
    '主持室(00:01:09): 林总，那我们就开始，邀请到陈明老师介绍应用，11点还有另一场。',
    'Linchunfeng(00:01:13): 周总，谢谢你了。',
    '主持室(00:01:18): 那先请陈鸣老师给大家讲一下。',
    '主持室-视频中发言人-01(00:01:20): 我演示数据查询。',
    '主持室-视频中发言人-02(00:01:31): 那吴总，您怎么看？',
    'tester(00:01:32): 我们建议联合测试。',
    '主持室-视频中发言人-02(00:01:34): 吴总这个接口怎么用？',
    'tester(00:01:35): 可以先注册。',
    'tester(00:01:38): 小鱼和春风你们还有问题吗？',
    '许小鱼(00:01:39): 没有。',
    'Linchunfeng(00:01:40): 我也没有。',
    'tester(00:01:45): 小雨你说吧。',
    '许小鱼(00:01:48): 我先问一下调用方式。',
    '主持室-视频中发言人-02(00:01:50): 我们先把这个会议结束，等下11点进入另外一个会议号。',
  ];
  const find = (s: string) => speakerClues(readIdentitySource(lines.join('\n')), s, 'p', []);
  it('主持与来宾互称不串号，拼音对照保留原稿用字', () => {
    expect(find('主持室').map((c) => c.name)).toContain('周总');
    expect(find('Linchunfeng').map((c) => c.name)).toEqual(expect.arrayContaining(['林总', '春风']));
    expect(find('许小鱼').map((c) => c.name)).toEqual(expect.arrayContaining(['许老师', '小雨']));
    expect(find('tester').map((c) => c.name)).toContain('吴总');
  });
  it('预告与交接用字不同时保留两处，主持续接只作线索', () => {
    expect(find('主持室-视频中发言人-01').map((c) => c.name)).toEqual(expect.arrayContaining(['陈明', '陈鸣']));
    expect(find('主持室-视频中发言人-02').map((c) => c.name)).toEqual(['周总']);
  });
  it('不沿用另一个房间的称呼，也不把普通提及认作点名', () => {
    expect(find('其他室-视频中发言人-02')).toEqual([]);
    expect(
      speakerClues(
        readIdentitySource('甲(00:01:11): 关于吴总上次说的事。\n乙(00:01:12): 我来处理一下。'),
        '乙',
        'p',
        [],
      ),
    ).toEqual([]);
  });
});
import { matchSignedSpeaker } from '../../../src/modules/meeting-notes/review/speakerDialogue.js';
it('同日另一场只引用同姓、同一具体短语的署名，不把同姓直接补成全名', () => {
  const clue = {
    kind: 'dialogue' as const,
    name: '孙总',
    quotes: [{ line: 2, target: true, text: '我先介绍港口专线的操作过程。' }],
  };
  const other = { id: 'm2', title: '第二场', content: '孙杰(00:00:12): 我们的港口专线正在测试。' };
  expect(matchSignedSpeaker(clue, [other])).toMatchObject({ name: '孙杰', line: 1, meetingId: 'm2' });
  expect(matchSignedSpeaker(clue, [{ ...other, content: '孙杰(00:00:12): 这是另外一项任务。' }])).toBeUndefined();
  expect(
    matchSignedSpeaker(clue, [other, { ...other, content: '孙涛(00:01:00): 港口专线是我的工作。' }]),
  ).toBeUndefined();
});
it('跨会已核账号进入第二轮并带出处进入终审，不直接升级为高可信', async () => {
  const text = 'LinMing(00:00:02): 我们人到齐了。';
  const f = setup(text, 'LinMing');
  const base = f.query.getMockImplementation()!;
  f.query.mockImplementation(async (sql, args) =>
    sql.includes('AS same_day')
      ? {
          rows: [
            {
              id: 'm-old',
              title: '早会',
              content: 'LinMing(00:00:01): 请开始吧。',
              bindings: [{ id: 'a', label: 'LinMing', name: '林明', aliases: [] }],
            },
          ],
        }
      : base(sql, args),
  );
  f.propose.mockResolvedValue(JSON.stringify({ items: [], leads: [] }));
  const r = await f.run({ ...input, sourceVersion: sourceHash(text) });
  expect(r.items).toMatchObject([{ person: { id: 'a' }, tier: 'medium' }]);
  const second = JSON.parse(f.propose.mock.calls[0][1]);
  expect(second.people[0].priorBinding).toBeTruthy();
  expect(f.audit.mock.calls[0][0].proposals[0].quotes).toMatchObject([
    { target: true },
    { target: false, confirmedName: '林明', title: '早会' },
  ]);
  expect(
    f.query.mock.calls
      .filter(([sql]) => sql.includes('kernel_egress_audit'))
      .slice(1)
      .every(([, args]) => args[8].includes('m-old')),
  ).toBe(true);
});

it('账号全名可由名字或花名点名及本人应答佐证，不要求已有档案', () => {
  const find = (call: string, answer: string, label = '陈晓宁(小宁)') =>
    speakerClues(
      readIdentitySource(`主持人(00:01:01):\n${call}\n\n${label}(00:01:09):\n${answer}`),
      label,
      'p',
      [],
    );
  for (const call of ['下午一起听一下，晓宁在的时候一块参加。', '小宁，你下午方便吗？']) {
    expect(find(call, '我随时都在，联系我就行。')).toMatchObject([
      { name: '陈晓宁', kind: 'dialogue', quotes: [{ text: call, target: false }, { target: true }] },
    ]);
  }
  expect(find('昨天我问过晓宁了。', '我随时都在，联系我就行。')).toEqual([]);
  expect(find('晓宁在吗？', '她今天不在，我帮她回复。')).toEqual([]);
  expect(find('小宁在吗？', '我随时都在。', '会议室(小宁)')).toEqual([]);
});

it('点名与本人应答的原文可送终审，不允许模型凭简称补出其他姓', async () => {
  const text = '主持人(00:00:01): 晓宁在吗？\n陈晓宁(小宁)(00:00:02): 我在，随时联系我。';
  const f = setup(text, '陈晓宁(小宁)');
  f.propose.mockResolvedValue(
    JSON.stringify({
      items: [],
      leads: [{ name: '张晓宁', refs: [1, 2], reason: '点名', caveat: '可能代答' }],
    }),
  );
  const r = await f.run({ ...input, sourceVersion: sourceHash(text) });
  expect(r.leads.map((l) => l.name)).toEqual(['陈晓宁']);
  expect(f.audit).toHaveBeenCalledOnce();
});

it('仅带花名的个人署名在没有候选时只作搜索提示', () => {
  const label = '陈晓宁(小宁)';
  const doc = readIdentitySource(label + '(00:00:02): 我先介绍今天的方案。');
  expect(speakerClues(doc, label, 'p', [])).toEqual([]);
  expect(speakerClues(doc, label, 'p', [], true)).toMatchObject([
    { name: '陈晓宁', reason: expect.stringContaining('仅账号署名') },
  ]);
  const borrowed = readIdentitySource(label + '(00:00:02): 我让晓宁来介绍今天的方案。');
  expect(speakerClues(borrowed, label, 'p', [], true)).toEqual([]);
  expect(speakerClues(doc, '李晓宁(小宁)', 'p', [], true)).toEqual([]);
});

it('全名提问与紧邻作答复用了同一动词，排除转述和第三人代答', () => {
  const find = (call: string, answer: string) => speakerClues(
    readIdentitySource(`主持人(00:01:01): ${call}\n陈晓宁(小宁)(00:01:02): ${answer}`),
    '陈晓宁(小宁)', 'p', []);
  expect(find('陈晓宁那边问了吗？', '供应商昨天问了，对方已回复。')).toMatchObject([{ name: '陈晓宁' }]);
  expect(find('陈晓宁那边问了吗？', '他昨天问了，我不清楚。')).toEqual([]);
  expect(find('你知道陈晓宁问了吗？', '我刚问了供应商。')).toEqual([]);
});

it('模型不能把共同在场者的原话单独用作声道归属证据', async () => {
  const text = '说话人2(00:01:01): 我跟那个小林在一块了。';
  const f = setup(text);
  f.propose.mockResolvedValue(JSON.stringify({items:[],leads:[{name:'小林', refs:[1],reason:'原话出现称呼',caveat:'同场'}]}));
  const r = await f.run({...input,sourceVersion:sourceHash(text)});
  expect(r.leads.map(l => l.name)).not.toContain('小林');
});
