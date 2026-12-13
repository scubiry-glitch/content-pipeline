import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Layout } from '../src/components/Layout';
import { mainNavItems, systemNavItems } from '../src/config/navigation';

vi.mock('../src/components/WorkspaceSwitcher', () => ({ WorkspaceSwitcher: () => null }));
vi.mock('../src/components/NotificationBell', () => ({ NotificationBell: () => null }));
vi.mock('../src/components/ThemeSwitcher', () => ({ ThemeSwitcher: () => null, ThemeSwitcherMini: () => null }));
vi.mock('../src/themes', () => ({ useTheme: () => ({}) }));

let view: ReactTestRenderer;
let events: EventTarget;
beforeEach(() => {
  events = new EventTarget();
  vi.stubGlobal('window', events);
  vi.stubGlobal('document', new EventTarget());
});
afterEach(() => {
  act(() => view.unmount());
  vi.unstubAllGlobals();
});
function mount(path: string) {
  act(() => { view = create(<MemoryRouter initialEntries={[path]}><Layout /></MemoryRouter>); });
  return view.root;
}
function key(key: string) {
  act(() => { events.dispatchEvent(Object.assign(new Event('keydown'), { key })); });
}

it('应用菜单覆盖所有主入口，任务列表不重复显示第二层导航，Esc 可关闭', () => {
  const root = mount('/tasks');
  expect(root.findAllByProps({ 'aria-label': '模块内导航' })).toHaveLength(0);
  const menu = root.findByProps({ 'aria-label': '切换应用' });
  act(() => menu.props.onClick());
  const links = root.findByProps({ 'aria-label': '全部应用' }).findAllByType('a').map(a => a.props.href);
  for (const { to } of [...mainNavItems, ...systemNavItems]) expect(links).toContain(to);
  key('Escape');
  expect(menu.props['aria-expanded']).toBe(false);
});

it('专家页保留二级导航，使用快捷导航搜索真实入口并跳转', () => {
  const root = mount('/expert-library');
  expect(root.findByProps({ 'aria-label': '模块内导航' }).findAllByType('a').length).toBeGreaterThan(1);
  act(() => root.findByProps({ 'aria-label': '搜索页面' }).props.onClick());
  const input = root.findByType('input');
  act(() => input.props.onChange({ target: { value: '任务中心' } }));
  key('Enter');
  expect(root.findAllByType('input')).toHaveLength(0);
  expect(root.findAllByProps({ 'aria-label': '模块内导航' })).toHaveLength(0);
});
