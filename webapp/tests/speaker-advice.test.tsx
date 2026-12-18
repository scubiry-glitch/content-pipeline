import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { SpeakerAdvice } from '../src/prototype/meeting/SpeakerAdvice';

const adviseSpeaker = vi.hoisted(() => vi.fn());
vi.mock('../src/api/meetingNotes', () => ({ meetingNotesApi: { adviseSpeaker } }));
it('展示现有推荐，先告知发送范围，再请求模型，仅交给用户复核', async () => {
  const review = vi.fn();
  adviseSpeaker.mockResolvedValue({
    items: [
      {
        person: { id: 'z', canonicalName: '周明' },
        reason: '回应点名',
        caveat: '可能代答',
        quotes: [{ title: '本场', line: 3, text: '我来说明' }],
      },
    ],
  });
  let view!: ReactTestRenderer;
  act(() => {
    view = create(
      <SpeakerAdvice meetingId="m" participantId="p" sourceVersion="v" candidates={[]} onReview={review} />,
    );
  });
  const click = async (label: string) =>
    act(async () => {
      await view.root
        .findAllByType('button')
        .find((b) => b.children.join('').includes(label))!
        .props.onClick();
    });
  await click('模型推荐');
  expect(adviseSpeaker).not.toHaveBeenCalled();
  expect(JSON.stringify(view.toJSON())).toContain('其他会议');
  await click('确认发送');
  expect(adviseSpeaker).toHaveBeenCalledWith('m', 'p', 'v');
  expect(JSON.stringify(view.toJSON())).toContain('可能代答');
  expect(review).not.toHaveBeenCalled();
  await click('复核周明');
  expect(review.mock.calls[0][0].person.id).toBe('z');
});
it('本地建议只显示前三人，取消后不发送', async () => {
  adviseSpeaker.mockClear();
  const candidates = ['甲', '乙', '丙', '丁'].map((id) => ({
    person: { id, canonicalName: id, role: null, org: null, aliases: [], personKind: 'person' },
    score: 1,
    reasons: [],
  }));
  const view = create(
    <SpeakerAdvice meetingId="m" participantId="p" sourceVersion="v" candidates={candidates} onReview={vi.fn()} />,
  );
  const buttons = () => view.root.findAllByType('button');
  expect(buttons().map((b) => b.children.join(''))).toEqual(['甲', '乙', '丙', '模型推荐']);
  act(() => buttons()[3].props.onClick());
  act(() =>
    buttons()
      .find((b) => b.children.join('') === '取消')!
      .props.onClick(),
  );
  expect(adviseSpeaker).not.toHaveBeenCalled();
});

import { BatchSpeakerAdvice } from '../src/prototype/meeting/BatchSpeakerAdvice';

function batchView() {
  const rows = ['a', 'b', 'c'].map((participantId) => ({ participantId, sourceVersion: 'v' }));
  let view!: ReactTestRenderer;
  act(() => {
    view = create(
      <BatchSpeakerAdvice meetingId="m" targets={[...rows, rows[0]]}>
        {rows.map((row) => (
          <SpeakerAdvice key={row.participantId} meetingId="m" {...row} candidates={[]} onReview={vi.fn()} />
        ))}
      </BatchSpeakerAdvice>,
    );
  });
  const button = (label: string) =>
    view.root.findAllByType('button').find((b) => b.children.join('').includes(label))!;
  const click = async (label: string) =>
    act(async () => {
      await button(label).props.onClick();
    });
  return { view, button, click };
}
it('批量确认一次，去重、失败继续，只重试失败项并在对应行显示证据', async () => {
  adviseSpeaker
    .mockReset()
    .mockResolvedValue({ items: [] })
    .mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce({
      items: [{ person: { id: 'x', canonicalName: '林明' }, reason: '回应', caveat: '待核', quotes: [] }],
    });
  const { view, click } = batchView();
  await click('全部推荐');
  expect(adviseSpeaker).not.toHaveBeenCalled();
  await click('确认发送');
  expect(adviseSpeaker.mock.calls.map((c) => c[1])).toEqual(['a', 'b', 'c']);
  expect(
    JSON.stringify(
      view.root
        .findAllByType(SpeakerAdvice)[1]
        .findAllByType('button')
        .map((b) => b.children),
    ),
  ).toContain('林明');
  await click('重试失败项');
  await click('确认发送');
  expect(adviseSpeaker.mock.calls.map((c) => c[1])).toEqual(['a', 'b', 'c', 'a']);
});
it('停止后不再发送排队中的标签', async () => {
  let finish!: (x: unknown) => void;
  adviseSpeaker.mockReset().mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { button, click } = batchView();
  await click('全部推荐');
  act(() => {
    void button('确认发送').props.onClick();
  });
  await click('停止');
  await act(async () => finish({ items: [] }));
  expect(adviseSpeaker).toHaveBeenCalledTimes(1);
});

it('处理期间确认过的标签不再发送，已返回的结果继续保留', async () => {
  let finish!: (x: unknown) => void;
  adviseSpeaker
    .mockReset()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue({ items: [] });
  const { view, button, click } = batchView();
  await click('全部推荐');
  act(() => {
    void button('确认发送').props.onClick();
  });
  act(() =>
    view.update(
      <BatchSpeakerAdvice
        meetingId="m"
        targets={[
          { participantId: 'a', sourceVersion: 'v' },
          { participantId: 'c', sourceVersion: 'v' },
        ]}
      >
        <SpeakerAdvice meetingId="m" participantId="a" sourceVersion="v" candidates={[]} onReview={vi.fn()} />
      </BatchSpeakerAdvice>,
    ),
  );
  await act(async () =>
    finish({
      items: [{ person: { id: 'x', canonicalName: '林明' }, reason: '回应', caveat: '待核', quotes: [] }],
    }),
  );
  expect(adviseSpeaker.mock.calls.map((c) => c[1])).toEqual(['a', 'c']);
  expect(button('复核林明')).toBeDefined();
});
it('区分模型已返回但没有候选，以及检索后没有调用模型', async () => {
  adviseSpeaker
    .mockReset()
    .mockResolvedValueOnce({ items: [], modelCalled: false })
    .mockResolvedValue({ items: [], modelCalled: true });
  const { view, click } = batchView();
  await click('全部推荐');
  await click('确认发送');
  const text = JSON.stringify(view.toJSON());
  expect(text).toContain('未调用模型');
  expect(text).toContain('模型已返回');
});
it('显示没有档案的称呼和职责线索，不提供直接绑定', async () => {
  adviseSpeaker.mockReset().mockResolvedValue({
    items: [],
    modelCalled: true,
    leads: [{ name: '陆老师', role: '验收负责人', reason: '点名', caveat: '可能代答', quotes: [] }],
  });
  const { view, click } = batchView();
  await click('全部推荐');
  await click('确认发送');
  const text = JSON.stringify(view.toJSON());
  expect(text).toContain('陆老师');
  expect(text).toContain('验收负责人');
  expect(text).not.toContain('暂无可核验');
  expect(view.root.findAllByType('button').some((b) => b.children.join('').includes('复核陆老师'))).toBe(false);
});
it('建议未通过校验时展示核验状态及原话', async () => {
  adviseSpeaker.mockReset().mockResolvedValue({
    items: [],
    leads: [],
    modelCalled: true,
    outcome: 'filtered',
    examples: [{ line: 2, text: '我看到了。' }],
  });
  const { view, click } = batchView();
  await click('全部推荐');
  await click('确认发送');
  const text = JSON.stringify(view.toJSON());
  expect(text).toContain('未通过校验');
  expect(text).toContain('我看到了。');
});
it('显示三轮结论和反证原文', async () => {
  adviseSpeaker.mockReset().mockResolvedValue({
    items: [],
    modelCalled: true,
    rounds: {
      profile: '负责流程审核',
      historyCount: 2,
      review: '有第三人称反证',
      counterexamples: [{ line: 7, text: '再跟小林他们确认' }],
    },
  });
  const { view, click } = batchView();
  await click('全部推荐');
  await click('确认发送');
  const text = JSON.stringify(view.toJSON());
  for (const part of ['负责流程审核', '有第三人称反证', '再跟小林他们确认']) expect(text).toContain(part);
});
it('批量按标签汇总三级，待核只展示证据和核实动作', async () => {
  const item = {
    person: { id: 'p', canonicalName: '李明' },
    reason: '交付物相同',
    caveat: '可能代答',
    quotes: [{ title: '本场', line: 8, target: false, speaker: '说话人3', text: '请说明' }],
  };
  adviseSpeaker
    .mockReset()
    .mockResolvedValueOnce({ items: [{ ...item, tier: 'high' }] })
    .mockResolvedValueOnce({
      items: [{ ...item, tier: 'medium', verify: '核对交付清单', person: { id: 'q', canonicalName: '杨青' } }],
    })
    .mockResolvedValueOnce({
      items: [],
      leads: [{ tier: 'low', role: '核对文档', reason: '原话', caveat: '待核', quotes: [] }],
    });
  const { view, click, button } = batchView();
  await click('全部推荐');
  await click('确认发送');
  const text = JSON.stringify(view.toJSON());
  for (const s of ['高可信 1', '中可信 1', '低可信 1', '核对交付清单', '杨青', '说话人3'])
    expect(text).toContain(s);
  expect(button('复核李明')).toBeDefined();
  expect(button('复核杨青')).toBeUndefined();
});
it('无需发送给模型就能看见已核出席线索，不能直接绑定', () => {
  adviseSpeaker.mockClear();
  const view = create(
    <SpeakerAdvice
      meetingId="m"
      participantId="p"
      candidates={[]}
      onReview={vi.fn()}
      clues={[{ name: '周明', kind: 'attendance', quotes: [{ line: 6, text: '核对接口字段', target: true }] }]}
    />,
  );
  const text = JSON.stringify(view.toJSON());
  for (const part of ['周明', '已确认出席', '核对接口字段']) expect(text).toContain(part);
  expect(view.root.findAllByType('button')).toHaveLength(0);
  expect(adviseSpeaker).not.toHaveBeenCalled();
});
it('跨会署名只作对照，展示来源和原文', () => {
  const view = create(
    <SpeakerAdvice
      meetingId="m"
      participantId="p"
      candidates={[]}
      onReview={vi.fn()}
      clues={[
        {
          name: '孙总',
          kind: 'dialogue',
          reason: '连续应答',
          quotes: [],
          related: {
            name: '孙杰',
            meetingId: 'other',
            title: '另场例会',
            term: '港口专线',
            line: 2,
            text: '我们测试港口专线。',
          },
        },
      ]}
    />,
  );
  const text = JSON.stringify(view.toJSON());
  for (const part of ['孙总', '连续应答', '孙杰', '另场例会', '我们测试港口专线。']) expect(text).toContain(part);
  expect(view.root.findAllByType('button')).toHaveLength(0);
});
