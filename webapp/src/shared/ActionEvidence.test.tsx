import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { ActionEvidence } from './ActionEvidence';
import { actionEvidenceApi } from '../api/actionEvidence';
vi.mock('../api/actionEvidence', () => ({ actionEvidenceApi: { preview: vi.fn(), review: vi.fn() } }));
const data = {
  meetingId: 'meet',
  sourceVersion: 'v',
  relocated: true,
  focus: { turn: 5, quote: '请你去约' },
  lines: [
    { turn: 5, text: '请你去约', kind: 'source' },
    { turn: 6, text: '我去约', kind: 'reply' },
  ],
};
const render = () =>
  create(
    <MemoryRouter>
      <ActionEvidence id="act" scopeId="scope" />
    </MemoryRouter>,
  );
it('按需预览，确认后只送版本，展示分步依据，不提交账本操作', async () => {
  vi.mocked(actionEvidenceApi.preview).mockResolvedValueOnce({ data } as any);
  vi.mocked(actionEvidenceApi.review).mockResolvedValueOnce({
    data: {
      state: 'accepted',
      basis: { state: 'assigned', source: data.focus },
      context: { state: 'accepted', source: data.focus, response: { turn: 6, quote: '我去约' } },
    },
  } as any);
  const r = render();
  const click = async (name: string) =>
    act(async () => {
      await r.root
        .findAllByType('button')
        .find((b) => b.children.join('').includes(name))!
        .props.onClick();
    });
  const out = () => JSON.stringify(r.toJSON());
  expect(actionEvidenceApi.preview).not.toHaveBeenCalled();
  await click('核对原话');
  expect(out()).toContain('请你去约');
  expect(out()).toContain('我去约');
  expect(actionEvidenceApi.review).not.toHaveBeenCalled();
  await click('确认发送');
  expect(actionEvidenceApi.review).toHaveBeenCalledWith('act', 'v', 'scope');
  expect(out()).toContain('已承接');
  expect(out()).toContain('明确指派');
  expect(out()).toContain('未改动账本');
});
it('证据不完整时不显示外发按钮', async () => {
  vi.mocked(actionEvidenceApi.preview).mockResolvedValueOnce({
    data: { ...data, issue: 'ambiguous', lines: [] },
  } as any);
  const r = render();
  await act(async () => {
    await r.root.findByType('button').props.onClick();
  });
  expect(JSON.stringify(r.toJSON())).not.toContain('确认发送');
  expect(JSON.stringify(r.toJSON())).toContain('人工核对');
});

it('预览过期后不保留原文，也不能直接沿用原确认', async () => {
  vi.mocked(actionEvidenceApi.preview).mockResolvedValueOnce({ data } as any);
  vi.mocked(actionEvidenceApi.review).mockRejectedValueOnce({ status: 409 });
  const r = render();
  await act(async () => {
    await r.root.findByType('button').props.onClick();
  });
  await act(async () => {
    await r.root.findAllByType('button')[1].props.onClick();
  });
  expect(JSON.stringify(r.toJSON())).not.toContain('请你去约');
  expect(JSON.stringify(r.toJSON())).toContain('重新核对');
  expect(r.root.findAllByType('button')).toHaveLength(1);
});
