import { act, create } from 'react-test-renderer';
import { it, expect, vi } from 'vitest';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { StorylineWorkspace } from './StorylineWorkspace';
import { LongitudinalView } from '../../prototype/meeting/LongitudinalView';
import { knowledgeRequest } from './knowledgeApi';

vi.mock('./knowledgeApi', () => ({ knowledgeRequest: vi.fn() }));
vi.mock('../../shared', () => ({
  useWorkspaceContext: () => ({ workspaceId: 'w' }),
  WorkspaceAccessNotice: () => null,
}));
vi.mock('../../shared/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('./useStorylineIndex', () => ({
  useStorylineIndex: () => ({ page: { cards: [], total: 0, next: null } }),
}));
vi.mock('./StorylineIndexTree', () => ({ StorylineIndexTree: () => null }));
vi.mock('./StorylineReader', () => ({ StorylineReader: () => null }));
vi.mock('./StorylineBoard', () => ({ StorylineBoard: () => null, boardLink: () => '/execution' }));
vi.mock('../../prototype/meeting/_axisShared', () => ({
  DimShell: ({ children }: { children: unknown }) => children,
}));
vi.mock('../../prototype/meeting/_scopeContext', () => ({
  useMeetingScope: () => ({ effectiveScopeId: 'sc' }),
}));
vi.mock('../../prototype/meeting/_mockToggle', () => ({ useForceMock: () => false }));
vi.mock('../meeting/topics/TopicBriefsView', () => ({ TopicBriefsView: () => <div>原始卡片</div> }));

const render = async (url: string) => {
  let root: ReturnType<typeof create>;
  await act(async () => {
    root = create(
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/kb/storylines" element={<StorylineWorkspace />} />
          <Route path="/kb/graph" element={<StorylineWorkspace />} />
          <Route path="/meeting/scopes" element={<LongitudinalView />} />
        </Routes>
      </MemoryRouter>,
    );
  });
  const content = JSON.stringify(root!.toJSON());
  await act(async () => root.unmount());
  return content;
};
it('知识库空目录和已有目录均保留原界面，可显式查看跨会重点，显式搜索、指定旧线与原始视图不被覆盖', async () => {
  const read = vi.mocked(knowledgeRequest);
  read.mockResolvedValue({
    data: {
      items: [
        { id: 'l', label: '交付验收', primary: true, meetings: 2, facts: [{ text: '联调记录' }], events: [] },
      ],
    },
  });
  expect(await render('/kb/storylines')).toContain('当前范围暂无故事线');
  expect(read).not.toHaveBeenCalled();
  expect(await render('/kb/storylines?view=focus')).toContain('联调记录');
  expect(read.mock.calls.at(-1)?.[0]).toEqual('/knowledge/storylines/focus?workspaceId=w');
  expect(await render('/meeting/scopes?scopeId=sc&tab=topics')).toContain('联调记录');
  expect(read.mock.calls.at(-1)?.[0]).toEqual('/knowledge/storylines/focus?workspaceId=w&scopeId=sc');
  expect(await render('/meeting/scopes?scopeId=sc&tab=topics&view=raw')).toContain('原始卡片');
  expect(await render('/kb/storylines?q=missing')).toContain('没有匹配');
  expect(await render('/kb/storylines?line=unavailable')).toContain('找不到所选故事线');
  expect(read).toHaveBeenCalledTimes(2);
});
it('当前范围只有单场时仍保留原始议题', async () => {
  vi.mocked(knowledgeRequest).mockResolvedValueOnce({ data: { items: [] } });
  expect(await render('/meeting/scopes?scopeId=sc&tab=topics')).toContain('原始卡片');
});
it('展开跨会重点可带同一范围进入索引规划，没有正式线身份的汇报不挂入口', async () => {
  const line = 'line:' + 'a'.repeat(64);
  const item = (id: string) => ({
    id,
    label: '进度',
    primary: true,
    meetings: 2,
    facts: [{ text: '待复验', kind: 'question', id: 'q', at: '2026-11-01', meetingId: 'm' }],
    events: [],
  });
  vi.mocked(knowledgeRequest).mockResolvedValue({ data: { items: [item(line), item('fact-x')] } });
  const url = '/kb/storylines?view=focus&scopeId=sc&thread=';
  expect(await render(url + line)).toContain(
    '/kb/graph?planThread=' + encodeURIComponent(line) + '&scopeId=sc',
  );
  expect(await render(url + 'fact-x')).not.toContain('planThread');
});
