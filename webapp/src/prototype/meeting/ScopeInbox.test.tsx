import { expect, it, vi } from 'vitest';
import { create, act } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { ReviewPanel } from './ScopeInbox';
const mocks = vi.hoisted(() => ({
  scopeReview: vi.fn(),
  scopeRecommendations: vi.fn().mockResolvedValue({ data: { reviewVersion: 'v1', items: [] } }),
  scopeDecision: vi.fn(),
  replacementScopes: vi.fn(),
}));
vi.mock('../../api/meetingNotes', () => ({ meetingNotesApi: mocks }));
it('无建议时按权限手选，不预选，不因 GET 写入', async () => {
  mocks.scopeReview.mockResolvedValue({
    meta: { display_state: 'ok' },
    data: {
      meeting: { title: '周会' },
      analysis: { state: 'missing' },
      bindings: [],
      suggestions: [],
      evidence: [],
      conflicts: [],
      deferredKinds: [],
      reviewVersion: 'v1',
      allowedActions: [{ action: 'assign', kind: 'project' }],
    },
  });
  mocks.replacementScopes.mockResolvedValue({ items: [{ id: 'p', name: '试制' }] });
  let root: any;
  await act(async () => {
    root = create(
      <MemoryRouter>
        <ReviewPanel id="m" onChange={() => {}} />
      </MemoryRouter>,
    );
  });
  const buttons = () => root.root.findAllByType('button');
  await act(async () =>
    buttons()
      .find((b: any) => b.children.join('') === '手选项目')
      .props.onClick(),
  );
  expect(root.root.findByType('select').props.value).toBe('');
  expect(mocks.scopeDecision).not.toHaveBeenCalled();
  expect(buttons().some((b: any) => b.children.join('') === '采纳')).toBe(false);
  await act(async () => root.unmount());
});
it('超时沿用请求键，冲突后只重读，不再次提交', async () => {
  vi.clearAllMocks();
  mocks.scopeReview.mockResolvedValue({
    meta: { display_state: 'ok' },
    data: {
      meeting: { title: '周会' },
      analysis: { state: 'succeeded' },
      bindings: [],
      suggestions: [],
      evidence: [],
      conflicts: [],
      deferredKinds: [],
      reviewVersion: 'v1',
      allowedActions: [{ action: 'defer', kind: 'project' }],
    },
  });
  mocks.scopeDecision.mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce({ status: 409 });
  let root: any;
  await act(async () => {
    root = create(
      <MemoryRouter>
        <ReviewPanel id="m" onChange={() => {}} />
      </MemoryRouter>,
    );
  });
  const click = (text: string) =>
    root.root
      .findAllByType('button')
      .find((b: any) => b.children.join('') === text)
      .props.onClick();
  await act(async () => click('暂缓项目'));
  await act(async () => click('重试原操作'));
  expect(mocks.scopeDecision).toHaveBeenCalledTimes(2);
  expect(mocks.scopeDecision.mock.calls[0]).toEqual(mocks.scopeDecision.mock.calls[1]);
  expect(mocks.scopeReview).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(root.toJSON())).toContain('请重新核对');
  await act(async () => root.unmount());
});
