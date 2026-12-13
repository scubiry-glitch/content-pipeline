import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { RSSSources } from '../src/pages/RSSSources';
import { RSSAssets } from '../src/pages/RSSAssets';
import { PopularAssets } from '../src/pages/PopularAssets';
import { rssSourcesApi } from '../src/api/client';

vi.mock('../src/api/client', () => ({ rssSourcesApi: {
  getAll: vi.fn(async () => ({ items: [] })),
  getProgress: async () => ({ progress: null }),
  getStats: async () => ({ totalSources: 0 }),
  getItems: async () => ({ items: [] }),
} }));
vi.mock('../src/services/assetUsageService', () => ({ assetUsageService: {
  getPopularAssets: async () => [{ asset: { id: 'a', title: '示例' }, quoteCount: 3 }],
} }));

let view: ReturnType<typeof create>;
async function mount(element: React.ReactElement) {
  await act(async () => { view = create(<MemoryRouter>{element}</MemoryRouter>); });
}
afterEach(() => { act(() => view.unmount()); });

it('采集管理读取空列表后结束加载', async () => {
  await mount(<RSSSources />);
  expect(JSON.stringify(view.toJSON())).toContain('暂无订阅源');
});
it('已读取的源名称、分类、网址和采集状态可见', async () => {
  vi.mocked(rssSourcesApi.getAll).mockResolvedValueOnce({ items: [
    { id: 'a', name: '科技周报', url: 'https://example.org/feed', isActive: true, category: 'tech' },
  ] } as Awaited<ReturnType<typeof rssSourcesApi.getAll>>);
  await mount(<RSSSources />);
  const body = JSON.stringify(view.toJSON());
  for (const text of ['科技周报', '科技', 'https://example.org/feed', '启用']) expect(body).toContain(text);
});
it('没有采集任务时也可以展开和收起进度', async () => {
  await mount(<RSSAssets />);
  const button = view.root.findAllByType('button').find(b => b.children.includes('查看进度'))!;
  await act(async () => { button.props.onClick(); });
  expect(button.props['aria-expanded']).toBe(true);
  expect(JSON.stringify(view.toJSON())).toContain('暂无运行中的采集任务');
  act(() => button.props.onClick());
  expect(button.props['aria-expanded']).toBe(false);
});
it('热门素材提供键盘可达的详情链接', async () => {
  await mount(<PopularAssets />);
  expect(view.root.findByType('a').props.href).toBe('/assets/a');
});

it('订阅源读取失败与空列表分开，重试成功后退出错误状态', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    vi.mocked(rssSourcesApi.getAll).mockRejectedValueOnce(new Error('offline'));
    await mount(<RSSSources />);
    const retry = view.root.findByProps({ role: 'alert' }).findByType('button');
    expect(retry.children).toContain('重试');
    expect(JSON.stringify(view.toJSON())).not.toContain('暂无订阅源');
    await act(async () => { await retry.props.onClick(); });
    expect(view.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).toContain('暂无订阅源');
  } finally {
    vi.restoreAllMocks();
  }
});
