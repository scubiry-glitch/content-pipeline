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
