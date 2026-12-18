import { afterEach, expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { overviewMounted } from '../src/components/moduleRecovery';
import { ErrorBoundary } from '../src/components/ErrorBoundary';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const failed = new TypeError('Failed to fetch dynamically imported module: https://mf.renos.life/assets/KnowledgeOverviewPage-0DMDMhjI.js');

function setup(pathname = '/kb', online = true) {
  const reload = vi.fn();
  const storage = new Map<string, string>();
  vi.stubGlobal('window', {
    location: { pathname, reload },
    navigator: { onLine: online },
    sessionStorage: {
      removeItem: (k: string) => storage.delete(k),
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
    },
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  return reload;
}

function crash(error: Error) {
  function Broken(): never { throw error; }
  let tree!: ReturnType<typeof create>;
  act(() => { tree = create(<ErrorBoundary><Broken /></ErrorBoundary>); });
  return tree;
}

it('知识库总览模块失败只自动刷新一次，再失败可手动重载，避开已失败的 lazy 实例', () => {
  const reload = setup();
  crash(failed).unmount();
  expect(reload).toHaveBeenCalledTimes(1);
  const retry = crash(failed);
  expect(reload).toHaveBeenCalledTimes(1);
  act(() => retry.root.findByProps({ className: 'btn btn-primary' }).props.onClick());
  expect(reload).toHaveBeenCalledTimes(2);
  retry.unmount();
  overviewMounted();
  crash(failed).unmount();
  expect(reload).toHaveBeenCalledTimes(3);
});

it.each([
  ['/kb', true, new Error('页面渲染异常')],
  ['/kb', true, new TypeError('Failed to fetch')],
  ['/kb', false, failed],
  ['/meeting/library', true, failed],
] as const)('普通渲染错误、接口失败、离线或其他页面不自动刷新 %s %s %s', (path, online, error) => {
  const reload = setup(path, online);
  crash(error).unmount();
  expect(reload).not.toHaveBeenCalled();
});

it('无法保存重试标记时不自动刷新', () => {
  const reload = setup();
  vi.spyOn(window.sessionStorage, 'setItem').mockImplementation(() => { throw new Error('disabled'); });
  crash(failed).unmount();
  expect(reload).not.toHaveBeenCalled();
});
