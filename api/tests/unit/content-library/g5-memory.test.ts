import { expect, it } from 'vitest';
import { discover, remember, type Entry, type Event } from '../../../scripts/knowledge/g5-memory.js';
import { trial } from '../../../scripts/knowledge/g5-trial.js';
import { measure, rank } from '../../../scripts/knowledge/g5-replay.js';
import { continuity, canContinue } from '../../../scripts/knowledge/g5-continuity.js';

const item: Entry = {
  id: 'a',
  ws: 'w',
  kind: 'commitment',
  meeting: 'm1',
  known: 1,
  owner: '甲',
  reference: ['委托方', '工单', '交付', '首批'],
};
const event: Event = {
  id: 'e',
  ws: 'w',
  meeting: 'm2',
  known: 8,
  day: 5,
  reference: item.reference,
  kind: 'transfer',
  from: '甲',
  to: '乙',
  proof: 'verified',
};
const read = (events: Event[], day = 9, known = 9, items = [item]) =>
  remember('w', items, events, day, known);
it('独立发现、补项目与换主体不丢唯一可追溯的旧线，重复不计第二场', () => {
  const facts = [1, 2, 3].map((n) => ({
    kind: 'meeting_question' as const,
    id: 'q' + n,
    meetingId: 'm' + n,
    at: '2026-01-0' + n,
    subjects: ['甲'],
    title: '议题:提前分账机制',
  }));
  const a = discover('w', [facts[0], facts[0]]);
  expect(a.lines).toHaveLength(0);
  const b = discover('w', facts, a);
  const c = discover(
    'w',
    facts.map((f) => ({ ...f, project: 'p' })),
    b,
  );
  expect(b.lines[0].raw).not.toBe(c.lines[0].raw);
  expect(b.lines[0].stable).toBe(c.lines[0].stable);
  expect(
    discover(
      'w',
      facts.map((f) => ({ ...f, subjects: ['甲', '乙'] })),
      b,
    ).lines[0].stable,
  ).toBe(b.lines[0].stable);
  expect(() => discover('other', facts, b)).toThrow();
});
it('拆线、汇合或同名全换来源不能依据名称继承旧身份', () => {
  const nodes = [1, 2, 3, 4].map((i) => ({
    id: String(i),
    meetingId: String(i),
    kind: 'meeting_question' as const,
    subjects: [],
    title: '议题:提前分账机制',
    at: null,
  }));
  const a = discover('w', nodes);
  const b = discover(
    'w',
    nodes.map((n, i) => ({ ...n, project: i < 2 ? 'p' : 'q' })),
    a,
  );
  expect(b.lines).toHaveLength(2);
  expect(b.lines.some((l) => l.stable === a.lines[0].stable)).toBe(false);
  const c = discover('w', nodes, b);
  expect(c.lines[0].stable).not.toBe(a.lines[0].stable);
  expect(
    discover(
      'w',
      nodes.map((n) => ({ ...n, id: 'new' + n.id })),
      a,
    ).lines[0].stable,
  ).not.toBe(a.lines[0].stable);
});
it('发生日与获知日独立，原承诺重投、后补移交与撤回', () => {
  expect(read([event], 6, 6)[0].owner).toBe('甲');
  expect(read([event], 4, 9)[0].owner).toBe('甲');
  expect(read([event, event], 6, 8, [item, item])).toMatchObject([{ owner: '乙', applied: ['e'] }]);
  expect(read([{ ...event, withdrawn: 9 }])[0].owner).toBe('甲');
  expect(read([{ ...event, withdrawn: 9 }], 6, 8)[0].owner).toBe('乙');
  expect(read([event], 6, 8, [{ ...item, hidden: true }])).toEqual([]);
});
it('只有当期可见的独立凭据可改变本人负责的批次，不能用项目或同名代替', () => {
  const other: Entry = { ...item, id: 'b', reference: ['委托方', '工单', '交付', '二批'] };
  expect(read([event], 9, 9, [item, other]).map((x) => x.owner)).toEqual(['乙', '甲']);
  for (const patch of [
    { hidden: true },
    { ws: 'x' },
    { from: '丙' },
    { proof: 'proposed' as const },
    { reference: undefined },
    { target: 'other' },
    { reference: other.reference, target: 'a' },
  ]) {
    expect(read([{ ...event, ...patch }])[0].owner).toBe('甲');
  }
  expect(read([event, { ...event, id: 'other', to: '丙' }])[0].owner).toBe('甲');
});
it('无凭据、矛盾、待核的关闭不生效，明确重开才可恢复', () => {
  const done: Event = { ...event, kind: 'complete', known: 5 };
  const later: Event = { ...done, id: 'later', kind: 'progress', day: 6, known: 6 };
  for (const proof of ['missing', 'contradiction', 'proposed'] as const)
    expect(read([{ ...done, proof }])[0].state).toBe('open');
  expect(read([done, { ...done, id: 'x', kind: 'cancel' }])[0].state).toBe('open');
  expect(read([later, done])[0].state).toBe('done');
  expect(read([done, { ...later, kind: 'reopen' }])[0].state).toBe('open');
});
it('B 用当前承诺作锚，C 的独立身份只在有完整同单凭据时保留，不能恢复历史内容', () => {
  const index = new Map<string, string>();
  const r = (items: Entry[]) => remember('w', items, [], 9, 9, index);
  const a = r([item])[0];
  const b = r([{ ...item, id: 'new', owner: '丙', known: 8 }])[0];
  expect(b.anchor).not.toBe(a.anchor);
  expect(b.independent).toBe(a.independent);
  expect(b.owner).toBe('丙');
  expect(b.sources).toEqual(['new']);
  expect(r([{ ...item, id: 'x', reference: undefined }])[0].independent).not.toBe(a.independent);
  expect(r([{ ...item, id: 'x', ws: 'other' }])).toEqual([]);
});
it('冲突项目、无批次不能自动并单，撤回后不能继承旧状态', () => {
  expect(
    read([event], 9, 9, [
      { ...item, project: 'p' },
      { ...item, id: 'b', project: 'q' },
    ]).map((x) => x.owner),
  ).toEqual(['甲', '甲']);
  const blank: Entry = { ...item, reference: ['甲', '工单', '交付', ''] };
  expect(read([], 9, 9, [blank, { ...blank, id: 'b' }])).toHaveLength(2);
  expect(
    read([{ ...event, target: 'a', reference: undefined }], 9, 9, [
      { ...item, hidden: true },
      { ...item, id: 'x' },
    ])[0].owner,
  ).toBe('甲');
});
it('自动对照只输出统计，顺序和重投不影响结果', () => {
  const report = trial();
  expect(report).toEqual(trial(true));
  expect(report.line).toEqual({ first: 0, follow: 1, transitions: 4, raw: 2, translated: 4 });
  expect(report.identity).toEqual({ total: 3, ledger: 2, B: 2, C: 3, natural: 3 });
  expect(report.existingOpenOffLine).toBe(2);
  expect(report.sameDeliveryAfterRenewal).toBe(true);
  expect(report.newWithoutProof).toBe(true);
  expect(report.state.correct).toBe(report.state.total);
  expect(report.state.total).toBeGreaterThan(10);
});

it('延迟交付、跨项目同名交付、首场来源消失后必须有独立依据', () => {
  const index = new Map<string, string>();
  const readAt = (ws: string, e: Entry) => remember(ws, [e], [], 20, 20, index)[0];
  const first = readAt('w', item);
  expect(readAt('w', { ...item, id: 'new', project: 'p' }).independent).toBe(first.independent);
  expect(readAt('other', { ...item, ws: 'other' }).independent).not.toBe(first.independent);
  const late = { ...item, day: 10, known: 15 };
  expect(remember('w', [late], [event], 9, 20)).toEqual([]);
  expect(remember('w', [late], [event], 11, 12)).toEqual([]);
  expect(remember('w', [late], [event], 11, 20)[0].owner).toBe('甲');
});

it('隐藏目标关系，只用在先会议召回，不能用同场、未来或冲突项目凑足预算', () => {
  const q = {
    id: 'now',
    kind: 'meeting_question' as const,
    title: '验收范围如何约定',
    at: '2026-01-03',
    meetingId: 'm',
    subjects: [],
    project: 'p',
  };
  const old = { ...q, id: 'old', meetingId: 'o', at: '2026-01-01', title: '验收范围' };
  const rows = [
    q,
    old,
    { ...old, id: 'future', at: '2026-01-04' },
    { ...old, id: 'bad', project: 'b' },
    { ...old, id: 'hidden', projectConflict: true },
    { ...old, id: 'same', meetingId: 'm' },
  ];
  expect(rank(q, rows, new Set())).toEqual(['question:old']);
  expect(rank(q, rows.slice(0, 1), new Set())).toEqual([]);
});
it('屏蔽已知跨会关系后核对目标，同一对证据不因重复或乱序多计', () => {
  const d = (i: number) => ({
    kind: 'meeting_signal' as const,
    signalType: 'decision' as const,
    scopeIds: [],
    id: String(i),
    meetingId: 'm' + i,
    title: i === 1 ? '联调报告' : '银行结算',
    at: '2026-01-0' + i,
    subjects: ['伙伴'],
  });
  const nodes = [d(1), { ...d(2), predecessors: [{ id: '1', rel: 'based_on' as const }] }];
  const edge = {
    from: 'decision:2',
    to: 'decision:1',
    rel: 'based_on',
    status: 'active' as const,
    meetingId: 'm2',
    cross: true,
    at: '2026-01-02',
  };
  const a = measure('w', nodes, ['m1', 'm2'], [edge, edge]);
  expect(a.pairs).toMatchObject({ total: 1, comparable: 1, inLine: 0, plain: 0 });
  expect(a).toEqual(measure('w', nodes.reverse(), ['m1', 'm2'], [edge]));
  expect(measure('w', nodes, ['m2', 'm1'], [edge]).pairs.comparable).toBe(0);
});

it('虚构对照先冻结前序，再揭示新批次、同一交付与缺据反例', () => {
  const out = continuity();
  expect(out).toEqual(continuity(true));
  expect(out.total).toBe(12);
  expect(out.withoutProof).toBeGreaterThan(0);
  expect(out.B).toEqual(out.C);
  expect(out.C.falseJoins).toBe(0);
  expect(out.C.correct).toBeLessThan(out.total);
  expect(out.C.correct).toBeGreaterThan(out.ledger.correct);
});
it('旧项目变成另一个正式项目不能用来源重叠替代正式移交', () => {
  const nodes = [1, 2].map((i) => ({
    kind: 'meeting_question' as const,
    id: String(i),
    meetingId: String(i),
    at: null,
    title: '议题:交付验收流程',
    project: 'east',
    subjects: [],
  }));
  const a = discover('w', nodes);
  const b = discover(
    'w',
    nodes.map((n) => ({ ...n, project: 'west' })),
    a,
  );
  expect(a.lines[0].stable).not.toBe(b.lines[0].stable);
});
it('缺少原始验收的普通进展不会恢复取消状态，多个责任说法冲突不能自动关闭', () => {
  const second = { ...item, id: 'd', meeting: 'm3', owner: '丙' };
  const out = read([{ ...event, kind: 'complete' }], 9, 9, [item, second]);
  expect(out[0]).toMatchObject({ state: 'open', conflict: true });
});

it('同一条凭据更正后不能继续把新旧工作当成同一个独立编号', () => {
  const index = new Map<string, string>();
  const initial = remember('w', [item], [], 2, 2, index)[0];
  const corrected: Entry = { ...item, reference: ['委托方', '另一工单', '交付', '首批'] };
  const other = remember('w', [corrected], [], 3, 3, index)[0];
  expect(other.independent).not.toBe(initial.independent);
  expect(canContinue(initial, other)).toBe(false);
  const again = remember('w', [corrected, { ...item, id: 'new' }], [], 4, 4, index);
  expect(new Set(again.map((f) => f.independent)).size).toBe(2);
});
it('保留一条来源不足以把几乎全换的工作继承下来', () => {
  const rows = [1, 2, 3, 4, 5].map((i) => ({
    id: String(i),
    meetingId: String(i),
    kind: 'meeting_question' as const,
    subjects: [],
    title: '议题:验收标准与流程',
    at: null,
  }));
  const a = discover('w', rows);
  const b = discover(
    'w',
    rows.map((r, i) => (i ? { ...r, id: 'n' + i } : r)),
    a,
  );
  expect(a.lines[0].stable).not.toBe(b.lines[0].stable);
});

it('按会议核对项目履历，临时项目线索不算正式项目，项目冲突不抹去会议关联', () => {
  const item = {
    kind: 'meeting_signal' as const,
    signalType: 'commitment' as const,
    scopeIds: [],
    subjects: [],
    title: '交付',
    at: '2026-01-01',
  };
  const nodes = [
    { ...item, id: 'a', meetingId: 'm1', project: 'p' },
    { ...item, id: 'b', meetingId: 'm1', projectConflict: true },
    { ...item, id: 'c', meetingId: 'm2', project: 'pending:线索' },
  ];
  expect(measure('w', nodes, ['m1', 'm2'], [], new Set(['m1'])).projectHistory).toEqual({
    meetings: 1,
    commitments: 2,
    offLine: 2,
    conflict: 1,
  });
});
