import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { SettingsProvider, useSettings } from '../src/contexts/SettingsContext';
import { useTheme, defaultTheme, getThemeById, THEME_STORAGE_KEY, type ThemeId } from '../src/themes';

const preferences = 'content-pipeline-settings';
let view: ReactTestRenderer | undefined;
let settings: ReturnType<typeof useSettings>;
let toolbar: ReturnType<typeof useTheme>;
let panel: ReturnType<typeof useTheme>;

function Toolbar() {
  toolbar = useTheme();
  return null;
}
function Panel() {
  settings = useSettings();
  panel = useTheme();
  return null;
}

function browser(initial: Record<string, string> = {}, dark = false) {
  const saved = new Map(Object.entries(initial));
  const storage = {
    getItem: vi.fn((key: string) => saved.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { saved.set(key, value); }),
    removeItem: vi.fn((key: string) => { saved.delete(key); }),
  };
  const listeners = new Set<() => void>();
  const media = {
    matches: dark,
    addEventListener: (_: string, fn: () => void) => { listeners.add(fn); },
    removeEventListener: (_: string, fn: () => void) => { listeners.delete(fn); },
  };
  const vars = new Map<string, string>();
  const classes = new Set<string>();
  const root = {
    style: { setProperty: (key: string, value: string) => vars.set(key, value) },
    setAttribute: (key: string, value: string) => vars.set(key, value),
    classList: {
      add: (key: string) => classes.add(key),
      remove: (key: string) => classes.delete(key),
      toggle: (key: string, enabled: boolean) => enabled ? classes.add(key) : classes.delete(key),
    },
  };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { localStorage: storage, matchMedia: () => media });
  vi.stubGlobal('document', { documentElement: root, body: { style: {} } });
  function check(id: ThemeId) {
    const theme = getThemeById(id);
    expect(toolbar.currentTheme).toBe(theme);
    expect(panel.currentTheme).toBe(theme);
    expect(vars.get('data-theme')).toBe(id);
    expect(vars.get('--background')).toBe(theme.colors.background);
    expect(classes.has('dark')).toBe(theme.isDark);
    expect(classes.has('dark-theme')).toBe(theme.isDark);
    expect(classes.has('light-theme')).toBe(!theme.isDark);
  }
  function system(next: boolean) {
    media.matches = next;
    act(() => listeners.forEach(fn => fn()));
  }
  return { saved, storage, listeners, check, system };
}

function mount() {
  act(() => {
    view?.unmount();
    view = create(<SettingsProvider><Toolbar /><Panel /></SettingsProvider>);
  });
}

afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  vi.unstubAllGlobals();
});

it('顶部和设置页共享主题，显式选择切换明暗模式，跟随系统时记住最近浅色色板', () => {
  const { check, system, listeners } = browser();
  mount();
  check(defaultTheme.id);
  act(() => toolbar.setTheme('business'));
  check('business');
  expect(settings.settings.theme).toBe('light');
  system(true);
  check('business');
  act(() => panel.setTheme('tech'));
  check('tech');
  expect(settings.settings.theme).toBe('dark');
  expect(settings.lightThemeId).toBe('business');
  act(() => settings.updateSetting('theme', 'system'));
  check('tech');
  mount();
  expect(settings.settings.theme).toBe('system');
  system(false);
  check('business');
  system(true);
  check('tech');
  act(() => settings.updateSetting('theme', 'light'));
  check('business');
  act(() => view?.unmount());
  expect(listeners.size).toBe(0);
});

it('迁移旧色板并在恢复本机默认时清除，重载后继续跟随系统', () => {
  const { saved, check, system } = browser({
    [preferences]: JSON.stringify({ theme: 'system', autoRefresh: false, refreshInterval: 60, defaultFilter: 'writing' }),
    [THEME_STORAGE_KEY]: 'mckinsey',
  }, true);
  mount();
  check('mckinsey');
  expect(settings.settings).toMatchObject({ theme: 'light', autoRefresh: false, refreshInterval: 60, defaultFilter: 'writing' });
  act(() => settings.resetSettings());
  check('tech');
  expect(saved.get(THEME_STORAGE_KEY)).not.toBe('mckinsey');
  mount();
  expect(settings.settings).toMatchObject({ theme: 'system', autoRefresh: true, refreshInterval: 30, defaultFilter: 'all' });
  system(false);
  check(defaultTheme.id);
});

it('无效偏好回退，保留旧显式深色及上次的浅色色板', () => {
  const { check } = browser({
    [preferences]: JSON.stringify({ theme: 'dark', autoRefresh: 'false', refreshInterval: 1, defaultFilter: 'unknown' }),
    [THEME_STORAGE_KEY]: 'business',
  });
  mount();
  check('tech');
  expect(settings.settings).toMatchObject({ autoRefresh: true, refreshInterval: 30, defaultFilter: 'all' });
  act(() => settings.updateSetting('theme', 'light'));
  check('business');
});

it('存储读取、写入失败时保留本次选择并告知用户，成功保存后解除提示', () => {
  const { storage, check } = browser();
  storage.getItem.mockImplementation(() => { throw new Error('denied'); });
  storage.setItem.mockImplementationOnce(() => { throw new Error('quota'); });
  mount();
  expect(settings.storageError).toBe(true);
  act(() => panel.setTheme('business'));
  check('business');
  expect(settings.storageError).toBe(true);
  act(() => settings.updateSetting('refreshInterval', 300));
  expect(settings.storageError).toBe(false);
  check('business');
});

it('损坏 JSON 不阻断页面，也不在初次加载时覆盖原值', () => {
  const { check, saved } = browser({ [preferences]: '{' });
  mount();
  check(defaultTheme.id);
  expect(settings.storageError).toBe(true);
  expect(saved.get(preferences)).toBe('{');
});

it('发生旧版偏好解析错误时仍可使用完整的独立色板', () => {
  const { check } = browser({ [preferences]: '{', [THEME_STORAGE_KEY]: 'tech' });
  mount();
  check('tech');
  expect(settings.storageError).toBe(true);
  act(() => settings.updateSetting('theme', 'light'));
  check(defaultTheme.id);
  expect(settings.storageError).toBe(false);
});

it('新版跟随系统模式优先于残留的旧色板，拒绝非法的间隔、筛选值和深色候选', () => {
  const { check, system } = browser({
    [preferences]: JSON.stringify({ theme: 'system', lightThemeId: 'tech', refreshInterval: '60', defaultFilter: 'toString' }),
    [THEME_STORAGE_KEY]: 'tech',
  });
  mount();
  check(defaultTheme.id);
  expect(settings.settings).toMatchObject({ theme: 'system', refreshInterval: 30, defaultFilter: 'all' });
  system(true);
  check('tech');
  act(() => settings.updateSetting('refreshInterval', 10));
  act(() => settings.updateSetting('defaultFilter', 'completed'));
  mount();
  expect(settings.settings).toMatchObject({ theme: 'system', refreshInterval: 10, defaultFilter: 'completed' });
});
