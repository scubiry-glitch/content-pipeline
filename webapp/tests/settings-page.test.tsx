import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Settings } from '../src/pages/Settings';
import { TasksProvider } from '../src/contexts/TasksContext';

const state = vi.hoisted(() => ({
  admin: true, storageError: false, autoRefresh: true, hosts: vi.fn(), archives: vi.fn(),
  update: vi.fn(), reset: vi.fn(), setTheme: vi.fn(), cached: vi.fn(),
}));
vi.mock('../src/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u', isSuperAdmin: state.admin }, currentWorkspace: { id: 'w', name: '样例工作区' } }),
}));
vi.mock('../src/hooks/useSWRConfig', () => ({ useCachedData: (...args: unknown[]) => { state.cached(...args); return {}; } }));
vi.mock('../src/components/WorkspacePill', () => ({ WorkspacePill: () => null }));
vi.mock('../src/contexts/SettingsContext', async original => ({
  ...(await original<object>()),
  useSettings: () => ({
    settings: { theme: 'light', autoRefresh: state.autoRefresh, refreshInterval: 60, defaultFilter: 'all', notifications: {} },
    updateSetting: state.update, resetSettings: state.reset, storageError: state.storageError, lightThemeId: 'terracotta',
  }),
}));
vi.mock('../src/themes/useTheme', async () => {
  const { defaultTheme, themes } = await import('../src/themes/config');
  return { useTheme: () => ({ currentTheme: defaultTheme, setTheme: state.setTheme, themes }) };
});
vi.mock('../src/pages/settings/ModelSettings', () => ({
  ModelSettings: () => { state.hosts(); return <input aria-label="模型草稿" />; },
}));
vi.mock('../src/pages/ArchiveSettingsSection', () => ({
  ArchiveSettingsSection: () => { state.archives(); return <div>归档表单</div>; },
}));
let root: ReactTestRenderer;
async function show(path = '/settings', hasDraft = false) {
  await act(async () => {
    root = create(<MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Settings /></MemoryRouter>, {
      createNodeMock: node => node.type === 'main' ? { querySelector: () => hasDraft ? {} : null } : null,
    });
  });
}
const content = () => JSON.stringify(root.toJSON());
const control = (label: string) => root.root.findByProps({ 'aria-label': label });
beforeEach(() => {
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.clearAllMocks();
  state.admin = true;
  state.storageError = false;
  state.autoRefresh = true;
});
afterEach(() => { act(() => root?.unmount()); vi.unstubAllGlobals(); });

it('进入偏好不加载模型和归档，提供实际可用的任务偏好和工作区入口', async () => {
  await show();
  expect(state.hosts).not.toHaveBeenCalled();
  expect(state.archives).not.toHaveBeenCalled();
  expect(content()).not.toContain('热点推送');
  expect(content()).toContain('/settings/workspaces/w');
  await act(async () => control('默认筛选').props.onChange({ target: { value: 'planning' } }));
  await act(async () => control('刷新间隔').props.onChange({ target: { value: '10' } }));
  await act(async () => control('自动刷新').props.onChange({ target: { checked: false } }));
  expect(state.update.mock.calls).toEqual([['defaultFilter', 'planning'], ['refreshInterval', 10], ['autoRefresh', false]]);
});

it('本机重置需要确认，存储不可用时提示偏好仅本次有效', async () => {
  state.storageError = true;
  await show();
  expect(content()).toContain('仅本次有效');
  await act(async () => control('恢复本机默认设置').props.onClick());
  expect(state.reset).not.toHaveBeenCalled();
  await act(async () => control('确认恢复默认').props.onClick());
  expect(state.reset).toHaveBeenCalledOnce();
});

it('归档深链也遵守权限，普通成员看不到归档配置', async () => {
  state.admin = false;
  await show('/settings?section=archive');
  expect(state.archives).not.toHaveBeenCalled();
  expect(content()).not.toContain('文档归档');
  expect(content()).toContain('个人偏好');
});

it('按需载入模型面板，分区切换保留已挂载的草稿', async () => {
  await show('/settings?section=models');
  await vi.waitFor(() => expect(state.hosts).toHaveBeenCalled());
  const field = control('模型草稿');
  const nav = root.root.findAllByType('a').find(a => a.props.href === '/settings')!;
  await act(async () => nav.props.onClick({ button: 0, preventDefault() {}, defaultPrevented: false }));
  expect(content()).toContain('个人偏好');
  expect(control('模型草稿')).toBe(field);
  expect(state.archives).not.toHaveBeenCalled();
});

it('任务轮询使用本机间隔并可关闭，避免五分钟去重窗口吞掉刷新', () => {
  act(() => { root = create(<TasksProvider cacheKey="tasks/a"><div /></TasksProvider>); });
  expect(state.cached.mock.lastCall?.[2].refreshInterval).toBe(60000);
  expect(state.cached.mock.lastCall?.[2].dedupingInterval).toBeLessThan(10000);
  state.autoRefresh = false;
  act(() => root.update(<TasksProvider cacheKey="tasks/a"><div /></TasksProvider>));
  expect(state.cached.mock.lastCall?.[2].refreshInterval).toBe(0);
});

it('有草稿时离开设置会确认，取消后留在当前分区，另开标签不受影响', async () => {
  const confirm = vi.fn(() => false);
  Object.assign(window, { confirm });
  await show('/settings?section=models', true);
  const links = root.root.findAllByType('a').filter(a => ['/', '/settings/workspaces', '/settings/workspaces/w'].includes(a.props.href));
  expect(links).toHaveLength(3);
  for (const link of links) {
    const event = { button: 0, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    await act(async () => link.props.onClick({ ...event, metaKey: true }));
    await act(async () => link.props.onClick(event));
    expect(event.defaultPrevented).toBe(true);
    expect(content()).toContain('模型草稿');
  }
  expect(confirm).toHaveBeenCalledTimes(3);
});
