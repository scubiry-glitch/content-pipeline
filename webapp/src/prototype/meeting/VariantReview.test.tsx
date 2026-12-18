import { expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import { VariantReview } from './VariantReview';

const api = vi.hoisted(() => ({ scopeReview: vi.fn(), getMeetingTranscript: vi.fn().mockResolvedValue({ turns: [] }) }));
vi.mock('../../api/meetingNotes', () => ({ meetingNotesApi: api }));
vi.mock('./_reviewPanels', () => ({ useParticipantReview: () => ({}), countUnconfirmed: () => 0 }));
vi.mock('../../apps/meeting/topics/TopicBriefsView', () => ({ TopicBriefsView: () => <p>复核列表</p> }));
vi.mock('./GenerationCenter', () => ({}));
vi.mock('./_qualityPanels', () => ({}));

async function renderReview(shared: boolean) {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(
      <MemoryRouter initialEntries={['/meeting/m1/c?tab=scope']}>
        <Routes>
          <Route path="/meeting/:id" element={<Outlet context={{
            meetingDetail: { shared }, detailState: 'ok', onScopeChange: vi.fn(),
          }} />}>
            <Route path="c" element={<VariantReview />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
  });
  return root;
}

it('核下直接展示本场归属审核，不打开弹窗或加载全局队列', async () => {
  api.scopeReview.mockReturnValue(new Promise(() => {}));
  const root = await renderReview(false);
  const tabs = root.root.findByType('nav').findAllByType('button');
  expect(tabs.map(t => t.children.join(''))).toEqual(['待复核', '归属审核', '参会人', '原文', '质量']);
  expect(root.root.findAllByType('dialog')).toHaveLength(0);
  expect(api.scopeReview).toHaveBeenCalledWith('m1', expect.anything());
  await act(async () => tabs[0].props.onClick());
  expect(JSON.stringify(root.toJSON())).toContain('复核列表');
  act(() => root.unmount());
});

it('分享页访问归属深链接仍回到待复核', async () => {
  api.scopeReview.mockClear();
  const root = await renderReview(true);
  expect(JSON.stringify(root.toJSON())).not.toContain('归属审核');
  expect(JSON.stringify(root.toJSON())).toContain('复核列表');
  expect(api.scopeReview).not.toHaveBeenCalled();
  act(() => root.unmount());
});
