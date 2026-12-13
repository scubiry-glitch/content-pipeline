import React from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { WorldShell } from '../src/apps/ceo/WorldShell';
import { CEOHomePane } from '../src/apps/ceo/CEOHomePane';

vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => ({ currentWorkspace: { id: 'w' } }) }));
vi.mock('../src/components/WorkspacePill', () => ({ WorkspacePill: () => null }));
vi.mock('../src/shared/WorkspaceScreen', () => ({ PageLoading: () => null }));
vi.mock('../src/apps/ceo/shared/PersonDrawerProvider', () => ({ PersonDrawerProvider: ({ children }: React.PropsWithChildren) => children }));
vi.mock('../src/apps/ceo/shared/PersonDrawer', () => ({ PersonDrawer: () => null }));
vi.mock('../src/apps/ceo/shared/CeoDirtyBar', () => ({ CeoDirtyBar: () => <aside>待更新</aside>, useCeoDirty: () => ({ items: [] }) }));

let view: ReturnType<typeof create>;
afterEach(() => {
  act(() => view?.unmount());
  vi.unstubAllGlobals();
});

it.each([
  ['/ceo/external/library', '/ceo/external/library', '/ceo/internal/ceo', false],
  ['/ceo/internal/ceo/compass', '/ceo/internal/ceo', '/ceo/external/meetings', true],
  ['/ceo/internal/ceo/planning', '/ceo/internal/ceo/planning', '/ceo/external/meetings', true],
])('导航标出当前分区，重选世界保留深链 %s', (path, active, other, internal) => {
  const location = path + '?scopeId=test#today';
  act(() => {
    view = create(<MemoryRouter initialEntries={[location]}><Routes>
      <Route path="/ceo" element={<WorldShell />}><Route path="*" element={<main />} /></Route>
    </Routes></MemoryRouter>);
  });
  const links = view.root.findAllByType('a');
  expect(links.find(l => l.props['aria-current'] === 'page')?.props.href).toBe(active);
  expect(links.find(l => l.props['aria-current'] === 'true')?.props.href).toBe(location);
  expect(links.map(l => l.props.href)).toContain(other);
  expect(view.root.findAllByType('aside')).toHaveLength(internal ? 1 : 0);
});

it('概览加载中和加载失败都保留房间入口，不把读不到的报告标为尚未生成', async () => {
  let reject!: (err: Error) => void;
  vi.stubGlobal('fetch', () => new Promise((_, fail) => { reject = fail; }));
  act(() => { view = create(<MemoryRouter><CEOHomePane /></MemoryRouter>); });
  const checkRooms = (expected: string) => {
    const cards = view.root.findAllByType('article');
    expect(cards).toHaveLength(6);
    cards.forEach(card => {
      expect(card.findByType('a').props.href).toMatch(/^\/ceo\/internal\/ceo\//);
      expect(card.findByType('header').findByType('span').children).toContain(expected);
    });
  };
  checkRooms('读取中…');
  await act(async () => { reject(new Error('unavailable')); });
  checkRooms('暂时不可用');
  expect(view.root.findByProps({ role: 'alert' }).findByType('button').children).toContain('重试');
});

it('规划台出错后可以直接重试，重试仍使用当前筛选范围', async () => {
  const { PlanningPage } = await import('../src/apps/ceo/planning/PlanningPage');
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/ceo/planning?')) requests.push(url);
    return new Response('{}', { status: 503 });
  });
  await act(async () => {
    view = create(<MemoryRouter initialEntries={['/?scopeId=demo']}><PlanningPage /></MemoryRouter>);
  });
  const retry = view.root.findByProps({ role: 'alert' }).findByType('button');
  expect(retry.children).toContain('重试');
  await act(async () => { retry.props.onClick(); });
  expect(requests).toHaveLength(2);
  requests.forEach(url => expect(url).toContain('scopeId=demo'));
});

it('房间用中文标题和真实返回链接，保留当前指标', async () => {
  const { Tower } = await import('../src/apps/ceo/rooms/Tower');
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/tower/dashboard')) {
      return new Response(JSON.stringify({ metric: { label: '责任清晰度', value: '80%' } }));
    }
    return new Promise(() => {});
  });
  await act(async () => { view = create(<MemoryRouter><Tower /></MemoryRouter>); });
  const header = view.root.findByType('header');
  expect(header.findByType('h1').children).toContain('协调');
  expect(header.findByType('a').props.href).toBe('/ceo/internal/ceo');
  expect(header.findAllByType('span').some(s => s.children.includes('80%'))).toBe(true);
});

it('外部世界保留今日、纪要和三轴入口，不展示固定的会议数量', async () => {
  const { ExternalMeetingsPane } = await import('../src/apps/ceo/external/ExternalMeetingsPane');
  const { ExternalLibraryPane } = await import('../src/apps/ceo/external/ExternalLibraryPane');
  act(() => { view = create(<MemoryRouter><ExternalMeetingsPane /><ExternalLibraryPane /></MemoryRouter>); });
  const destinations = view.root.findAllByType('a').map(a => a.props.href);
  expect(destinations).toEqual(expect.arrayContaining([
    '/meeting/today', '/meeting/library', '/meeting/axes/people', '/meeting/axes/projects', '/meeting/axes/knowledge',
  ]));
  expect(new Set(destinations).size).toBe(destinations.length);
  expect(JSON.stringify(view.toJSON())).not.toContain('最近 48 场');
});

it('外脑图书馆提供可直接收藏的专家入口，去掉模拟专家数和规划文案', async () => {
  const { BrainShell } = await import('../src/apps/ceo/brain/BrainShell');
  const { BrainStub } = await import('../src/apps/ceo/brain/BrainStub');
  act(() => {
    view = create(<MemoryRouter initialEntries={['/ceo/internal/brain/expert-library']}><Routes>
      <Route path="/ceo/internal/brain" element={<BrainShell />}><Route path=":sub" element={<BrainStub />} /></Route>
    </Routes></MemoryRouter>);
  });
  expect(view.root.findAllByType('a').map(a => a.props.href)).toEqual(expect.arrayContaining([
    '/expert-panorama', '/expert-debate', '/mental-models', '/expert-scheduling',
  ]));
  expect(JSON.stringify(view.toJSON())).not.toMatch(/12 位 S 级|34 个模型|Boardroom/);
});

it('任务读取失败和真正的空队列分开，仍允许切换模块查看最新进度', async () => {
  const { TasksRoom } = await import('../src/apps/ceo/brain/TasksRoom');
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/overview')) return new Response(JSON.stringify({ byModule: {}, recentLlmCalls: 0 }));
    if (url.includes('module=mn')) return new Response(JSON.stringify({
      items: [{ id: 'm', module: 'mn', axis: 'people', state: 'running', progress_pct: 30 }],
    }));
    return new Response('{}', { status: 503 });
  });
  await act(async () => { view = create(<TasksRoom />); });
  expect(view.root.findByProps({ role: 'alert' }).children.join('')).toContain('暂时无法读取');
  await act(async () => { view.root.findAllByType('button').find(b => b.children.includes('会议'))!.props.onClick(); });
  expect(view.root.findByType('progress').props.value).toBe(30);
  expect(view.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
});
