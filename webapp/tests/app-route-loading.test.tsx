import { createRoutesFromElements, matchRoutes } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { appRoutes } from '../src/App';
import { TaskListRoute } from '../src/legacyRoutes';
import { RequireAuth } from '../src/components/RequireAuth';

vi.mock('../src/themes', () => ({ initTheme() {} }));
const routes = createRoutesFromElements(appRoutes);

function branch(path: string) {
  const matches = matchRoutes(routes, path);
  expect(matches?.at(-1)?.route.path, path).not.toBe('*');
  expect(matches?.length, path).toBeGreaterThan(0);
  return matches!.map(m => (m.route.element as React.ReactElement)?.type);
}

it.each(['/', '/dashboard', '/tasks'])('%s 登录后才挂载任务列表和轮询', path => {
  const stack = branch(path);
  expect(stack).toContain(RequireAuth);
  expect(stack.indexOf(TaskListRoute)).toBeGreaterThan(stack.indexOf(RequireAuth));
});

it.each(['/home-preview', '/meeting/today', '/meeting/axes/people', '/kb', '/kb/storylines', '/ceo/internal/ceo',
  '/assets/reports/abc', '/expert-network', '/tasks/abc/reviews', '/settings', '/login',
  '/meeting/shared/abc/detail/a'])('%s 无需读取全站任务列表', path => {
  const stack = branch(path);
  expect(stack).not.toContain(TaskListRoute);
  if (path === '/login' || path.includes('/shared/')) expect(stack).not.toContain(RequireAuth);
  else expect(stack).toContain(RequireAuth);
});

it.each(['/home-preview', '/ceo/internal/ceo/compass/atlas', '/ceo/internal/brain/library', '/ceo/internal/ceo/boardroom',
  '/content-library/wiki', '/admin/users', '/expert-knowledge-graph', '/sentiment', '/tasks/abc/overview',
  '/assets/reports/abc'])('%s 注册为按需加载页面', path => {
  expect(branch(path).at(-1)).toMatchObject({ $$typeof: Symbol.for('react.lazy') });
});
