import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Link, MemoryRouter } from 'react-router-dom';
import { ExpertBody, StudioBody } from './DirectoryFeeds';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../../../../api/client', () => ({ default: { get, post } }));

const stats = { status: 'success', data: { total: 11, seniors: 3, domains: 2,
  byDomain: { E05: { name: '消费', count: 4 }, E07: { name: '人工智能', count: 7 } } } };
const result = { status: 'success', data: [
  { id: 'x/1', name: '林顾问', domain: '消费', title: '品牌研究员', reason: '领域匹配' },
  { id: 'x2', name: '张顾问', domain: '消费', title: '研究员' },
] };
let tree: ReactTestRenderer;
async function mount(Body: typeof ExpertBody, workspaceId = 'a') {
  const view = <MemoryRouter><Body workspaceId={workspaceId} /></MemoryRouter>;
  await act(async () => { if (tree) tree.update(view); else tree = create(view); });
}
const content = () => JSON.stringify(tree.toJSON());
const links = () => tree.root.findAllByType('a').map(el => el.props.href);
const enter = (value: string) => act(() => tree.root.findByType('input').props.onChange({target:{value}}));
const submit = () => act(async () => { tree.root.findByType('form').props.onSubmit({ preventDefault() {} }); });
function deferred<T>() {
  let done!: (data: T) => void;
  const promise = new Promise<T>(resolve => { done = resolve; });
  return { promise, done };
}
beforeEach(() => { vi.resetAllMocks(); });
afterEach(() => { if (tree) act(() => tree.unmount()); tree = undefined!; });

it('仅查询可见专家统计，输入时不发送，手动提交后直达匹配档案', async () => {
  get.mockResolvedValue(stats);
  post.mockResolvedValue(result);
  await mount(ExpertBody);
  expect(get.mock.calls.map(([path]) => path)).toEqual(['/expert-library/stats']);
  expect(content()).toContain('人工智能');
  enter('  消费品牌  ');
  expect(post).not.toHaveBeenCalled();
  await submit();
  expect(post).toHaveBeenCalledWith('/expert-library/match', { text:'消费品牌', topK:3 }, expect.objectContaining({signal: expect.anything()}));
  expect(content()).toContain('品牌研究员');
  expect(links()).toEqual(expect.arrayContaining(['/expert-admin/x%2F1',
    '/expert-debate?topic=%E6%B6%88%E8%B4%B9%E5%93%81%E7%89%8C&experts=x%2F1',
    '/expert-debate?topic=%E6%B6%88%E8%B4%B9%E5%93%81%E7%89%8C&experts=x%2F1%2Cx2']));
  enter('其他议题');
  expect(content()).not.toContain('林顾问');
});

it('空白不提交，失败后可再次提交，空结果与失败分开显示', async () => {
  get.mockResolvedValue(stats);
  post.mockRejectedValueOnce(Error()).mockResolvedValueOnce({ status: 'success', data: [] });
  await mount(ExpertBody);
  enter('   ');
  await submit();
  expect(post).not.toHaveBeenCalled();
  enter('住宅');
  await submit();
  expect(content()).toContain('匹配失败');
  await submit();
  expect(content()).toContain('未找到');
  expect(content()).not.toContain('匹配失败');
});

it('切换工作区清除议题和名单，丢弃旧请求的迟到响应', async () => {
  const late = deferred<typeof result>();
  get.mockResolvedValue(stats);
  post.mockReturnValue(late.promise);
  await mount(ExpertBody);
  enter('旧区议题');
  await submit();
  await mount(ExpertBody,'b');
  expect(post.mock.calls[0][2].signal.aborted).toBe(true);
  await act(async () => late.done(result));
  expect(content()).not.toMatch(/旧区议题|林顾问/);
});

it('工坊打开当前任务阶段，隐藏任务不展示，新建入口沿用原页弹窗', async () => {
  get.mockResolvedValue({ total:3, items:[
    {id:'t/1',topic:'周报',status:'writing',progress:56},
    {id:'q',topic:'初稿',status:'reviewing',progress:70},
    {id:'z',topic:'隐藏',is_hidden:true,status:'planning'},
  ] });
  await mount(StudioBody);
  expect(get.mock.calls[0][0]).toBe('/production');
  expect(content()).toContain('56%');
  expect(content()).not.toContain('隐藏');
  expect(links()).toEqual(expect.arrayContaining(['/tasks/t%2F1/writing', '/tasks/q/reviews']));
  expect(tree.root.findAllByType(Link).find(link=>link.props.to === '/tasks')?.props.state).toEqual({createTask:true});
});

it('工坊加载失败可重试，切换后不回填上一个工作区的任务', async () => {
  const late = deferred<unknown>();
  get.mockReturnValueOnce(late.promise).mockRejectedValueOnce(Error()).mockResolvedValueOnce({total:0,items:[]});
  await mount(StudioBody);
  await mount(StudioBody, 'b');
  expect(get.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => { tree.root.findByType('button').props.onClick(); });
  await act(async () => late.done({ total:1, items:[{id:'x',topic:'旧任务'}] }));
  expect(content()).not.toMatch(/旧任务|重试/);
  expect(content()).toContain('暂无');
});

it('未选择工作区时不读取任何数据', async () => {
  await mount(StudioBody, '');
  await mount(ExpertBody, '');
  expect(get).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});
