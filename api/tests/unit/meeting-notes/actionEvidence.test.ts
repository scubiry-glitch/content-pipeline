import { describe, expect, it, vi } from 'vitest';
import {
  assembleEvidence,
  reviewEvidence,
} from '../../../src/modules/meeting-notes/review/actionEvidence.js';
const turns = ['不相干的讨论', '再约一下？', '你赶快约一下。', '行。', '我明天去寄样品。', '月底结账。'].map(
  (text, i) => ({ n: i + 1, text, speaker: 'p' + i }),
);
const proof = (anchors = [2, 3], turn = 2, quote = '再约一下？') =>
  assembleEvidence(turns, anchors, [{ turn, quote }]);
const source = { turn: 3, quote: '你赶快约一下' };
const reply = { turn: 4, quote: '行。' };
const assigned = { state: 'assigned', source };
const accepted = { state: 'accepted', source, response: reply };
describe('G10 承诺复核', () => {
  it('汇集多个引用，交叠的后续发言不重复，原引用优先', () => {
    const p = proof([3, 2, 3]);
    expect(p.lines.map((x) => [x.turn, x.kind])).toEqual([
      [2, 'source'],
      [3, 'source'],
      [4, 'reply'],
      [5, 'reply'],
    ]);
    expect(p.focus).toEqual({ turn: 2, quote: '再约一下？' });
  });
  it('只修复唯一错位，旧位置不外发，歧义、失效位置、纪要均不推断', () => {
    expect(proof([1, 3], 1).lines.map((x) => x.turn)).toEqual([2, 3, 4, 5]);
    expect(proof([1, 3], 1).relocated).toBe(true);
    expect(
      assembleEvidence([...turns, { ...turns[1], n: 7 }], [1], [{ turn: 1, quote: '再约一下？' }]).issue,
    ).toBeTruthy();
    expect(proof([2, 80]).issue).toBeTruthy();
    expect(assembleEvidence(turns, [1], [{ source: 'summary', quote: '再约一下？' }]).issue).toBeTruthy();
  });
  it('长发言保留焦点，远处引用仍保留，纪要矛盾留人工', () => {
    const t = [{ n: 1, text: '甲'.repeat(900) + '今天确认库存。', speaker: null }, ...turns.slice(1)];
    const p = assembleEvidence(t, [1, 6], [{ turn: 1, quote: '今天确认库存。' }]);
    expect(p.lines[0].text).toContain('今天确认库存。');
    expect(p.lines[0].text.length).toBeLessThan(400);
    expect(p.lines.at(-1)?.turn).toBe(6);
    expect(
      assembleEvidence(t, [1], [{ turn: 1, quote: '今天确认库存。' }, { source: 'summary_conflict' }]).issue,
    ).toBeTruthy();
  });
  it('两轮独立读，原话确定分工，明确回应再显示承接', async () => {
    const call = vi.fn().mockResolvedValueOnce(assigned).mockResolvedValueOnce(accepted);
    const result = await reviewEvidence(proof(), call);
    expect(result).toMatchObject({ state: 'accepted', basis: assigned, context: accepted });
    expect(call.mock.calls[0][0].lines.map((x: any) => x.turn)).toEqual([2, 3]);
    expect(call.mock.calls[1][0].lines.map((x: any) => x.turn)).toEqual([2, 3, 4, 5]);
    expect(JSON.stringify(call.mock.calls[1][0])).not.toContain('assigned');
  });
  it.each([
    [assigned, { state: 'none', source }],
    [{ state: 'pending', source }, accepted],
    [{ state: 'assigned', source: reply }, accepted],
    [assigned, { ...accepted, response: { turn: 5, quote: '行。' } }],
    [assigned, { ...accepted, response: { turn: 1, quote: '不相干的讨论' } }],
    [assigned, { state: 'accepted', source }],
    [assigned, { ...accepted, source: { turn: 2, quote: '再约一下' } }],
    [assigned, { state: 'done', source }],
  ])('两轮冲突、越界引文或缺少承接依据时留待确认 %#', async (a, b) => {
    const call = vi.fn().mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    expect((await reviewEvidence(proof(), call)).state).toBe('pending');
  });
  it('无法定位就不调用模型；无新发言只调用一次', async () => {
    const call = vi.fn().mockResolvedValue({ state: 'none', source: { turn: 6, quote: '月底结账' } });
    expect((await reviewEvidence(proof([2], 2, '不存在原话'), call)).state).toBe('pending');
    expect(call).not.toHaveBeenCalled();
    expect((await reviewEvidence(proof([6], 6, '月底结账'), call)).state).toBe('none');
    expect(call).toHaveBeenCalledTimes(1);
  });
});

it('同一轮换了动作，或跳过了中间的问题才出现简短附和，均不能认作接单', async () => {
  const p = assembleEvidence(
    [
      ...turns.slice(0, 2),
      { n: 3, speaker: 'p1', text: '你赶快约一下。另请寄样品。' },
      { n: 4, speaker: 'p2', text: '现在可以共享屏幕吗？' },
      { n: 5, speaker: 'p3', text: '可以。' },
    ],
    [2, 3],
    [{ turn: 2, quote: '再约一下？' }],
  );
  for (const later of [
    { state: 'accepted', source: { turn: 3, quote: '另请寄样品' }, response: { turn: 5, quote: '可以。' } },
    { state: 'accepted', source, response: { turn: 5, quote: '可以。' } },
  ]) {
    const result = await reviewEvidence(
      p,
      vi.fn().mockResolvedValueOnce(assigned).mockResolvedValueOnce(later),
    );
    expect(result.state).toBe('pending');
  }
});
it('原话和后续均未形成任务时保留首轮类型', async () => {
  const call = vi
    .fn()
    .mockResolvedValueOnce({ state: 'none', source })
    .mockResolvedValueOnce({ state: 'pending', source });
  expect((await reviewEvidence(proof(), call)).state).toBe('none');
});

it('旧账本的引文实际位于另一处已引用的发言时，保留第一处独立证据', () => {
  expect(
    proof([1, 2], 1)
      .lines.filter((l) => l.kind === 'source')
      .map((l) => l.turn),
  ).toEqual([1, 2]);
});
