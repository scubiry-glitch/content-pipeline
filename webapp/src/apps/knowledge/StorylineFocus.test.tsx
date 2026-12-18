import { create, act } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { it, expect, vi } from 'vitest';
import { StorylineFocus } from './StorylineFocus';
import { knowledgeRequest } from './knowledgeApi';
vi.mock('./knowledgeApi', () => ({ knowledgeRequest: vi.fn() }));
vi.mock('../../shared', () => ({ useWorkspaceContext: () => ({ workspaceId: 'w' }) }));
const item = {
  id: 'line',
  label: '桥梁验收',
  primary: true,
  meetings: 3,
  basis: 'relation',
  events: [{ meetingId: 'report', turn: 3, rel: 'completes', at: '2026-01-05', to: 'commitment:c' }],
  facts: [
    {
      kind: 'commitment',
      text: '交付验收报告',
      id: 'c',
      at: '2026-01-02',
      meetingId: 'original',
      turn: 5,
      state: 'done',
    },
  ],
};
const view = (scopeId?: string) => (
  <MemoryRouter>
    <StorylineFocus scopeId={scopeId} view={scopeId ? 'meeting' : 'knowledge'} />
  </MemoryRouter>
);
it('默认只看主线，展开能回到原始承诺和最新汇报，切范围后清除旧信息', async () => {
  const load = vi.mocked(knowledgeRequest);
  load.mockResolvedValueOnce({
    data: { items: [item, { ...item, id: 'other', primary: false, label: '另一议题', events: [] }] },
  });
  let r: ReturnType<typeof create>;
  await act(async () => {
    r = create(view('scope'));
  });
  expect(load.mock.calls.at(-1)?.[0]).toContain('scopeId=scope');
  const tree = () => JSON.stringify(r.toJSON());
  expect(tree()).toContain('桥梁验收');
  expect(tree()).not.toContain('另一议题');
  expect(tree()).toContain('view=raw');
  await act(async () => {
    r.root.findByProps({ 'aria-expanded': false }).props.onClick();
  });
  expect(tree()).toContain('/kb/storylines?view=focus&scopeId=scope&thread=line');
  expect(tree()).toContain('/kb/storylines?lens=discovery&scopeId=scope');
  expect(tree()).toContain('report/c?tab=transcript&turn=3');
  expect(tree()).toContain('original/c?tab=transcript&turn=5');
  await act(async () => {
    r.root.findByProps({ 'aria-pressed': false }).props.onClick();
  });
  expect(tree()).toContain('另一议题');
  load.mockRejectedValueOnce(new Error('denied'));
  await act(async () => {
    r.update(view('next'));
  });
  expect(tree()).not.toContain('桥梁验收');
  expect(tree()).toContain('重试');
  expect(load.mock.calls.at(-1)?.[0]).toContain('scopeId=next');
});
it('知识库能直接读自动主线，没有可靠跨会证据时不编造', async () => {
  vi.mocked(knowledgeRequest)
    .mockResolvedValueOnce({ data: { items: [item] } })
    .mockResolvedValueOnce({ data: { items: [] } });
  let r: ReturnType<typeof create>;
  await act(async () => {
    r = create(view());
  });
  expect(JSON.stringify(r!.toJSON())).toContain('交付验收报告');
  await act(async () => {
    r.update(view('empty'));
  });
  expect(JSON.stringify(r!.toJSON())).toContain('暂无');
});

it('首屏只显示六条重点，搜索可以找到折叠的补充线索', async () => {
  const items = Array.from({ length: 9 }, (_, i) => ({
    ...item,
    id: 'key' + i,
    label: '独立交付' + i,
    primary: i < 8,
  }));
  vi.mocked(knowledgeRequest).mockResolvedValueOnce({ data: { items } });
  let r: ReturnType<typeof create>;
  await act(async () => {
    r = create(view('scope'));
  });
  expect(r!.root.findAllByType('article')).toHaveLength(6);
  await act(async () => {
    r.root.findByType('input').props.onChange({ target: { value: '交付8' } });
  });
  expect(r!.root.findAllByType('article')).toHaveLength(1);
  expect(JSON.stringify(r!.toJSON())).toContain('独立交付8');
});
