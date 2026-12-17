import { it, expect } from 'vitest';
import { buildBoard } from '../../../src/modules/content-library/views/storylineBoard.js';
import type { LineFact } from '../../../src/modules/content-library/storylines/issues.js';
import {
  matchIssues,
  type IssueHint,
} from '../../../src/modules/content-library/storylines/issueGrouping.js';
const date = new Date('2026-12-01');
function fact(
  id: string,
  text: string,
  kind: LineFact['kind'] = 'question',
  extra: Partial<LineFact> = {},
): LineFact {
  return { id, text, kind, meetingId: id, at: '2026-11-01', ...extra };
}
const a = fact('a', '外仓货物最迟何时运抵？');
const b = fact('b', '外仓到货日期定在下周三', 'decision');
const unrelated = fact('c', '外仓的消防验收由谁负责？');
const ref = (f: LineFact) => f.kind + ':' + f.id;
function view(facts: LineFact[], hints: IssueHint[], assigned = true) {
  const line = { lineId: 'L', label: '外仓', key: 'x', ids: facts.map(ref) };
  const context = matchIssues(facts, new Map(facts.map((f, i) => [ref(f), hints[i]])));
  return buildBoard(assigned ? [line] : [], facts, date, undefined, undefined, context);
}
const similar = [{ vector: [1, 0] }, { vector: [0.96, 0.28] }];
it('跨会换词可归为同一问题，证据、决策链接和提问状态分别保留', () => {
  const line = view([a, b, unrelated], [...similar, { vector: [0.25, 0.968] }]).items[0];
  expect(line.issues).toHaveLength(2);
  const issue = line.issues.find((i) => i.issueId)!;
  expect(issue.facts.map((f) => f.id).sort()).toEqual(['a', 'b']);
  expect(issue.basis).toContain('semantic');
  expect(issue.evolution?.meetingCount).toBe(2);
  expect(line.attention.map((f) => f.id).sort()).toEqual(['a', 'c']);
  expect(line.version).not.toBe(view([a, b, unrelated], [{}, {}, {}]).items[0].version);
});
it('同场不同议程、不同项目和被排除来源不靠相似度或同名主体合并', () => {
  for (const [l, r] of [
    [{ project: 'x' }, { project: 'y' }],
    [{ blocked: true }, {}],
    [{ agendaId: 'A' }, { agendaId: 'B' }],
  ]) {
    const facts = [a, { ...b, meetingId: 'a' }];
    expect(
      view(facts, [
        { ...similar[0], ...l },
        { ...similar[1], ...r },
      ]).items[0].issues,
    ).toHaveLength(2);
  }
  expect(view([a, unrelated], [{ agendaId: 'A' }, { agendaId: 'A' }]).items[0].issues).toHaveLength(2);
});
it('同议程、原文定位与实质用词能相互印证，金额、条件和立场不折成复述', () => {
  const one = fact('1', '改造预算增加到三万元', 'decision', { meetingId: 'm', anchors: [3] });
  const two = fact('2', '反对提高改造预算到五万元', 'tension', { meetingId: 'm', anchors: [3] });
  const h = { agendaId: 'x' };
  const line = view([one, two], [h, h]).items[0];
  expect(line.issues).toHaveLength(1);
  expect(line.issues[0].facts).toHaveLength(2);
  expect(line.attention[0].reasons).toContain('disagreement');
});
it('不将 A-B、B-C 相似传播为 A-C，且重投、乱序及不同工作区的同名正文不会串组', () => {
  const c = fact('3', '外仓到货后如何验收？');
  const hints = [{ vector: [1, 0] }, { vector: [0.94, 0.341] }, { vector: [0.767, 0.642] }];
  const v = view([a, b, c], hints);
  expect(v.items[0].issues).toHaveLength(2);
  expect(view([c, b, a, c], [hints[2], hints[1], hints[0], hints[2]])).toEqual(v);
  expect(view([a, b], [{}, {}]).items[0].issues).toHaveLength(2);
});
it('未归线候选与正式归属分账，已有有效关系可跨措辞，端点失效即撤销', () => {
  const hints = [{ links: [ref(b)] }, {}];
  const suggested = view([a, b, unrelated], [...hints, {}], false);
  expect(suggested.reviewIssues).toEqual([
    expect.objectContaining({ sources: [ref(b), ref(a)], basis: ['relation'] }),
  ]);
  expect(suggested.totals).toMatchObject({ assigned: 0, sources: 3 });
  expect(suggested.unassigned).toHaveLength(3);
  expect(view([a], [hints[0]], false).reviewIssues).toEqual([]);
  expect(JSON.stringify(view([a], [hints[0]], false))).not.toContain(ref(b));
});

it('跨会同题需要双方都能排除同线的次选，通用主体不能把竞争目标串起来', () => {
  const facts = [
    fact('n1', '海运货物破损应该怎样赔偿？'),
    fact('n2', '承运商承担货物破损赔偿费用', 'decision'),
    fact('n3', '海运货物的报关委托由谁负责？'),
  ];
  const h = [{ vector: [1, 0, 0] }, { vector: [0.76, 0.65, 0] }, { vector: [0.42, 0, 0.907] }];
  const g = view(facts, h).items[0].issues;
  expect(g).toHaveLength(2);
  expect(
    g
      .find((i) => i.issueId)
      ?.facts.map((f) => f.id)
      .sort(),
  ).toEqual(['n1', 'n2']);
  const other = { ...facts[2], text: '破损货物赔偿是否由第三方承担？' };
  expect(
    view([...facts.slice(0, 2), other], [...h.slice(0, 2), { vector: [0.75, 0, 0.661] }]).items[0].issues,
  ).toHaveLength(3);
});

it('同一机构抬头不是议题，不同业务不能被冒号前缀合并', () => {
  const bank = [fact('a', '启星公司：二期厂房消防验收'), fact('b', '启星公司：仓库夜班招聘')];
  expect(view(bank, [{}, {}]).items[0].issues).toHaveLength(2);
});
it('先按真实项目和排除状态隔离，再折叠同名问题，不能在旧标题分组时跨过边界', () => {
  const facts = [a, { ...a, id: 'd', meetingId: 'n' }];
  for (const hints of [
    [{ project: 'A' }, { project: 'B' }],
    [{ blocked: true }, {}],
  ]) {
    expect(view(facts, hints).items[0].issues).toHaveLength(2);
  }
});
it('已出现在决策与行动区的同一对来源，不再弹出第二组待核对议题', () => {
  const task = fact('z', '本周收到仓库的发货确认', 'commitment', { implements: b.id });
  const board = view([task, b], [{}, {}], false);
  expect(board.followUps).toHaveLength(1);
  expect(board.reviewIssues).toHaveLength(0);
});
it('议题组合顺序不改变同一组的历史地址、来源或状态，跨线无推断', () => {
  const first = view([b], [{}]).items[0].issues[0];
  const combined = view([a, b], similar).items[0].issues[0];
  expect(combined.issueId).toBe(first.issueId);
  const risk = fact('x', '保险未购买', 'risk', { related: 'b' });
  const result = view([a, b, risk], [...similar, {}]);
  expect(result.items[0].attention.some((f) => f.kind === 'risk')).toBe(true);
  expect(
    result.items[0].issues
      .flatMap((i) => i.facts.flatMap((f) => f.sources))
      .map(ref)
      .sort(),
  ).toEqual([ref(a), ref(b), ref(risk)].sort());
});

it('正文独立复现的议题短标题可以与另一场会议的行动接续', () => {
  const decision = fact('d', '付款周期：要求交付后七天内付清', 'decision');
  const task = fact('s', '付款周期请采购方出具确认函', 'commitment');
  expect(view([decision, task], [{ project: 'p' }, { project: 'p' }]).items[0].issues).toHaveLength(1);
});

it('同一业务抬头后追问的属性不同，不能把抬头本身当成多份依据', () => {
  const one = fact('q1', '园区搬迁前需要重新评估设备吗？');
  const two = fact('q2', '园区搬迁仪式定在哪天？');
  const line = view([one, two], [{ vector: [1, 0] }, { vector: [0.8, 0.6] }]).items[0];
  expect(line.issues).toHaveLength(2);
});
it('投影内不同项目的替代引用不能将两条决策归为同题或误报改判', () => {
  const first = fact('old', '延后安全培训', 'decision');
  const next = fact('new', '启动设备招标', 'decision', { supersedes: 'old' });
  const card = view([first, next], [{ project: 'a' }, { project: 'b' }]).items[0];
  expect(card.issues).toHaveLength(2);
  expect(card.current).toHaveLength(2);
});
it('历史决策退出当前候选集后仍承认账本中的有效替代关系', () => {
  const old = fact('old', '沿用旧排班', 'decision', { state: 'superseded' });
  const latest = fact('now', '实行轮值', 'decision', { supersedes: old.id });
  const ctx = matchIssues([old, latest], new Map([[ref(latest), { project: 'p' }]]));
  const result = buildBoard(
    [{ key: 'k', lineId: 'l', label: '排班', ids: [ref(latest)] }],
    [old, latest],
    date,
    '2026-01-01',
    undefined,
    ctx,
  );
  expect(result.items[0].changes.find((e) => e.id === 'now')?.type).toBe('replaced');
});
