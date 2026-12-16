import { describe, it, expect, vi } from 'vitest';
import { planRoster, type RosterMeeting } from '../../../src/modules/meeting-notes/hygiene/rosterPlan.js';
import { runRosterInventory } from '../../../src/modules/meeting-notes/hygiene/rosterInventory.js';

function meeting(id: string, name = '陈清禾', overrides: Partial<RosterMeeting> = {}): RosterMeeting {
  return { id, content: name + '(00:01:20): 本周计划 ' + id, participants: [], mentions: [], ...overrides };
}
const member = { id: 'p', canonicalName: '王秋宁', aliases: ['王小秋'], personKind: 'person' };
const two = [meeting('a'), meeting('b')];
const one = (x: RosterMeeting) => planRoster([x], [], [])[0];

describe('每日花名册 · 身份门槛', () => {
  it('两个独立的具名发言头才建人，保留每份原文的行号和版本', () => {
    const [p] = planRoster(two, [], []);
    expect(p).toMatchObject({ name: '陈清禾', action: 'create', meetings: 2 });
    expect(p.evidence.map((e) => e.lines)).toEqual([[1], [1]]);
    expect(p.evidence[0].hash).toHaveLength(64);
  });
  it('同场映射、同一份原稿、同场多个发言头都不增加独立场数', () => {
    const p = planRoster([two[0], { ...two[0], id: 'dup' }, { ...two[1], canonicalId: 'a' }], [], []);
    expect(p[0]).toMatchObject({ action: 'review', meetings: 1 });
    expect(one(meeting('c', '', { content: two.map((m) => m.content).join('\n') })).action).toBe('review');
  });
  it('单场需明确确认的对照表和对应实名发言，不把编号声道整条绑定给某人', () => {
    const content =
      '> 发言人对照（会后确认）：1＝王秋宁（小秋）、2＝陈清禾。\n王秋宁  00:25\n记录进度\n说话人2(00:00:26):我来。';
    const result = planRoster([meeting('a', '', { content })], [], []);
    expect(result.map((p) => [p.name, p.action])).toEqual([['王秋宁', 'create']]);
    expect(result[0].evidence[0].lines).toEqual([1, 2]);
    for (const marker of ['待确认', '未确认', '尚未确认', '等待确认', '有待确认', '撤回确认', '']) {
      expect(one(meeting('a', '', { content: content.replace('会后确认', marker) })).action).toBe('review');
    }
  });
  it('空白发言、纯标点和下一个人的话不能作为发言证据', () => {
    for (const label of ['陈清禾', '陈清禾@甲公司']) {
      const empty = two.map((m) => ({ ...m, content: label + '(00:01:20): …\n王秋宁(00:01:30): ' + m.id }));
      expect(planRoster(empty, [], []).some((p) => p.name === '陈清禾')).toBe(false);
    }
    const multiline = meeting('m', '', { content: '陈清禾  00:15\n\n具体分工另发。' });
    expect(one(multiline).name).toBe('陈清禾');
  });
  it('不推翻本场名册里的人工结论，也不把不同单位同名人绑在一起', () => {
    for (const extra of [
      { confirmedPersonId: 'other' },
      { identityStatus: 'rejected' },
      { id: 'abc27202-1438-4018-8406-456de66c4420' },
    ]) {
      const m = meeting('m', '王秋宁', { visible: [{ name: '王秋宁', ...extra }] });
      expect(planRoster([m], [member], []).some((p) => p.action === 'bind')).toBe(false);
    }
    const employee = { ...member, org: '甲公司' };
    expect(planRoster([meeting('m', '王秋宁@乙公司')], [employee], [])[0].action).toBe('review');
  });
  it('仅提及的旧稿保留人工覆盖和驳回，不根据同名账号猜人', () => {
    const mentions = [{ raw: '陈清禾', status: 'pending' }];
    const base = { content: '请陈清禾协助', mentions };
    const [p] = planRoster(
      [
        ...two,
        meeting('c', '', { ...base, overrides: { 陈清禾: 'other' } }),
        meeting('d', '', { ...base, participants: [{ raw: '陈清禾', status: 'confirmed', personId: 'other' }] }),
        meeting('e', '', { ...base, mentions: [{ raw: '陈清禾(别的账号)', status: 'pending' }] }),
        meeting('f', '', { ...base, visible: [{ name: '陈清禾', confirmedPersonId: 'other' }] }),
      ],
      [],
      [],
    );
    expect(p.mentions).toHaveLength(0);
  });
  it('唯一已建实名用现有 id，不把已有别名再建成人', () => {
    for (const name of ['王秋宁', '王小秋']) {
      expect(planRoster([meeting('a', name)], [member], [])[0]).toMatchObject({ action: 'bind', personId: 'p' });
    }
  });
  it('单账号多人对话、异名自报各自送复核，不能借用其他场次的可信证据', () => {
    const clean = meeting('a', '王秋宁');
    const mixed = meeting('b', '王秋宁', {
      content: '王秋宁(00:00:01): 我打断你一下。',
      mentions: [{ raw: '王秋宁', status: 'pending' }],
    });
    const intro = meeting('c', '王秋宁', { content: '王秋宁(00:00:02): 大家好，我叫陈清禾。' });
    const prior = meeting('d', '王秋宁', { attendanceReasons: ['single_account_dialogue'] });
    const plan = planRoster([clean, mixed, intro, prior], [member], []);
    expect(
      plan.filter((p) => p.action === 'bind').flatMap((p) => [...p.evidence, ...p.mentions].map((e) => e.meetingId)),
    ).toEqual(['a']);
    expect(plan.filter((p) => p.action === 'review').flatMap((p) => p.evidence.map((e) => e.meetingId))).toEqual([
      'b',
      'c',
      'd',
    ]);
    expect(planRoster([clean, mixed], [], []).some((p) => p.action === 'create')).toBe(false);
    const settled = { ...mixed, mentions: [{ raw: '王秋宁', status: 'resolved', personId: member.id }] };
    expect(planRoster([settled], [member], [])).toHaveLength(0);
  });
  it('同音档案和不同已登记账号不会靠同名抢占绑定', () => {
    const speaker = meeting('m', '王秋宁(小雨)');
    const known = { ...member, aliases: ['王秋宁(小秋)'] };
    expect(planRoster([speaker], [known], [])[0].action).toBe('review');
    expect(
      planRoster(
        [meeting('n', '王秋宁')],
        [member, { ...member, id: 'p2', aliases: [], canonicalName: '王秋凝' }],
        [],
      )[0].action,
    ).toBe('review');
  });
  it('纯转述、会议室、日期、机构、角色、编号、元数据均不能发起建档', () => {
    for (const name of [
      '李总',
      '发言人2',
      '王老师',
      '中信银行',
      '研究院',
      '会议主题',
      '录制链接',
      '第一组',
      '2026年3月1日',
      '王建国-视频中发言人-02',
      '海洋之心',
      '张三、李四',
      '王思远(项目组)',
    ]) {
      expect(
        planRoster([meeting('a', name), meeting('b', name)], [], []).some((p) => p.action === 'create'),
        name,
      ).toBe(false);
    }
    expect(
      planRoster(
        two.map((x) => ({ ...x, content: '向陈清禾汇报', mentions: [{ raw: '陈清禾', status: 'pending' }] })),
        [],
        [],
      ).some((p) => p.action === 'create'),
    ).toBe(false);
  });
  it('不猜同音，不吞掉同名的不同单位，不把相互冲突的账号当一个人', () => {
    const homophone = { ...member, canonicalName: '陈青河' };
    expect(planRoster(two, [homophone], [])[0].action).toBe('review');
    expect(planRoster([...two, meeting('c', '陈青河')], [], []).every((p) => p.action === 'review')).toBe(true);
    expect(planRoster([meeting('a', '王秋宁')], [member, { ...member, id: 'p2' }], [])[0].action).toBe('review');
    expect(planRoster([meeting('a', '陈清禾(星光)'), meeting('b', '陈清禾(雨燕)')], [], [])[0].action).toBe('review');
    expect(planRoster([meeting('a', '陈清禾@甲公司'), meeting('b', '陈清禾@乙公司')], [], [])[0].action).toBe('review');
  });
  it('忽略、驳回、已有人工覆盖、失效的观察、已处理记录不被机器人推翻', () => {
    expect(planRoster(two, [], ['陈清禾'])).toHaveLength(0);
    const samples: Partial<RosterMeeting>[] = [
      { participants: [{ raw: '陈清禾', status: 'rejected' }] },
      { participants: [{ raw: '陈清禾', status: 'pending', observedHash: 'old' }] },
      { overrides: { 陈清禾: 'manual' } },
      { mentions: [{ raw: '陈清禾', status: 'pending', rejected: ['p'] }] },
      { mentions: [{ raw: '陈清禾', status: 'resolved', personId: 'manual' }] },
    ];
    for (const extra of samples) {
      expect(planRoster([{ ...two[0], ...extra }, two[1]], [], []).some((p) => p.action === 'create')).toBe(false);
    }
  });
  it('只有名单或无主任务不能成为发言人，历史提及只补有原文佐证的同名记录', () => {
    const mentions = [{ raw: '陈清禾', status: 'pending' }];
    const [p] = planRoster(
      [
        ...two,
        meeting('c', '', { content: '请陈清禾协助', mentions }),
        meeting('d', '', { content: '请相关人员协助', mentions }),
      ],
      [],
      [],
    );
    expect(p.evidence.map((e) => e.meetingId)).toEqual(['a', 'b']);
    expect(p.mentions.map((e) => e.meetingId)).toEqual(['c']);
  });
});

describe('每日花名册 · 工作区开关', () => {
  it('未启用时只读开关，写入必须在工作区事务里', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const withWorkspace = vi.fn(async (s: string, f: Function) => f({ query }));
    const result = await runRosterInventory({ query, withWorkspace }, 'ws');
    expect(withWorkspace).toHaveBeenCalledWith('ws', expect.any(Function));
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toContain('workspaces');
    expect(query.mock.calls[0][1]).toContain('ws');
    expect(result).toBeUndefined();
  });
});
