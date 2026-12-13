import React from 'react';
import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { HotTopics } from '../src/pages/HotTopics';

const getAll = vi.hoisted(() => vi.fn());
const sources = vi.hoisted(() => vi.fn().mockResolvedValue({ items: [] }));
vi.mock('../src/api/client', () => ({ hotTopicsApi: { getAll }, rssSourcesApi: { getAll: sources } }));

it('热点页失败时可重试，切换筛选后仍能恢复列表，不请求不可见的 RSS 列表', async () => {
  getAll.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ items: [
    { id: 'local', title: '议题', trend: 'up', source: '内部', hotScore: 51, createdAt: '2026-12-04' },
  ] });
  let view!: ReturnType<typeof create>;
  await act(async () => { view = create(<MemoryRouter><HotTopics /></MemoryRouter>); });
  const button = (name: string) => view.root.findAllByType('button').find(n => n.children.join('').includes(name))!;
  expect(view.root.findByProps({ role: 'alert' }).children.join('')).toContain('加载');
  await act(async () => { await button('刷新').props.onClick(); });
  expect(sources).not.toHaveBeenCalled();
  expect(view.root.findByProps({ href: '/hot-topics/local' })).toBeDefined();
  act(() => button('下降').props.onClick());
  expect(view.root.findAllByProps({ href: '/hot-topics/local' })).toHaveLength(0);
  act(() => button('全部热点').props.onClick());
  expect(view.root.findByProps({ href: '/hot-topics/local' })).toBeDefined();
  view.unmount();
});
