import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { defaultTheme, getThemeById, themes } from '../themes/config';
import { THEME_STORAGE_KEY, type Theme, type ThemeId } from '../themes/types';
import { applyTheme } from '../themes/utils';

export const REFRESH_INTERVALS = [10, 30, 60, 300];
export const TASK_STATUS_FILTERS = [
  { key: 'all', label: '全部任务' },
  { key: 'pending', label: '待处理' },
  { key: 'planning', label: '选题中' },
  { key: 'researching', label: '研究中' },
  { key: 'writing', label: '写作中' },
  { key: 'reviewing', label: '评审中' },
  { key: 'completed', label: '已完成' },
];

export interface UserSettings {
  theme: 'light' | 'dark' | 'system';
  autoRefresh: boolean;
  refreshInterval: number;
  defaultFilter: string;
}

type Preferences = UserSettings & { lightThemeId: ThemeId };

const STORAGE_KEY = 'content-pipeline-settings';
const defaults: Preferences = {
  theme: 'system',
  lightThemeId: defaultTheme.id,
  autoRefresh: true,
  refreshInterval: 30,
  defaultFilter: 'all',
};

interface SettingsContextType {
  settings: UserSettings;
  lightThemeId: ThemeId;
  currentTheme: Theme;
  storageError: boolean;
  setTheme: (id: ThemeId) => void;
  updateSetting: <K extends keyof UserSettings>(key: K, value: UserSettings[K]) => void;
  resetSettings: () => void;
}

const SettingsContext = createContext<SettingsContextType | undefined>(undefined);

function normalize(saved: Partial<Preferences>, legacyId?: string | null): Preferences {
  // 旧版色板选择和显示模式是两个独立键。首次读取时保留用户手选的色板，
  // 显式明暗模式优先。新版用 lightThemeId 记忆浅色偏好，跟随系统也不会丢失。
  const legacy = themes.find(t => t.id === legacyId);
  const light = themes.find(t => !t.isDark && t.id === (saved.lightThemeId ?? legacyId));
  let mode: UserSettings['theme'] = 'system';
  if (saved.theme === 'light' || saved.theme === 'dark') mode = saved.theme;
  else if (legacy) mode = legacy.isDark ? 'dark' : 'light';

  return {
    ...saved,
    lightThemeId: light?.id ?? defaults.lightThemeId,
    theme: mode,
    autoRefresh: typeof saved.autoRefresh === 'boolean' ? saved.autoRefresh : defaults.autoRefresh,
    refreshInterval: saved.refreshInterval && REFRESH_INTERVALS.includes(saved.refreshInterval)
      ? saved.refreshInterval : defaults.refreshInterval,
    defaultFilter: TASK_STATUS_FILTERS.find(item => item.key === saved.defaultFilter)?.key ?? defaults.defaultFilter,
  };
}

function readSettings() {
  if (typeof window === 'undefined') return { settings: defaults, storageError: false };
  let saved: Partial<Preferences> = {};
  let storageError = false;
  let legacyId: string | null = null;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) saved = parsed;
    else storageError = true;
  } catch {
    storageError = true;
  }
  if (saved.lightThemeId === undefined) {
    try {
      legacyId = window.localStorage.getItem(THEME_STORAGE_KEY);
    } catch {
      storageError = true;
    }
  }
  return { settings: normalize(saved, legacyId), storageError };
}

function useSystemDark() {
  const [media] = useState(() => typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : null);
  const [dark, setDark] = useState(!!media?.matches);
  useEffect(() => {
    if (!media) return;
    const sync = () => setDark(media.matches);
    media.addEventListener?.('change', sync);
    sync();
    return () => media.removeEventListener?.('change', sync);
  }, [media]);
  return dark;
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [initial] = useState(readSettings);
  const [settings, setSettings] = useState(initial.settings);
  const [storageError, setStorageError] = useState(initial.storageError);
  const systemDark = useSystemDark();
  const dark = settings.theme === 'system' ? systemDark : settings.theme === 'dark';
  const currentTheme = getThemeById(dark ? 'tech' : settings.lightThemeId);

  useLayoutEffect(() => {
    if (typeof document !== 'undefined') applyTheme(currentTheme);
  }, [currentTheme]);

  useEffect(() => {
    // 仅在主动修改时持久化。读取失败时不覆盖旧值，系统外观变化也不改写偏好。
    if (settings === initial.settings || typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
      if (settings.theme === 'system') window.localStorage.removeItem(THEME_STORAGE_KEY);
      else window.localStorage.setItem(THEME_STORAGE_KEY, settings.theme === 'dark' ? 'tech' : settings.lightThemeId);
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }, [initial, settings]);

  function setTheme(id: ThemeId) {
    const palette = getThemeById(id);
    setSettings(previous => ({
      ...previous,
      theme: palette.isDark ? 'dark' : 'light',
      lightThemeId: palette.isDark ? previous.lightThemeId : palette.id,
    }));
  }

  function updateSetting<K extends keyof UserSettings>(key: K, value: UserSettings[K]) {
    setSettings(previous => normalize({ ...previous, [key]: value }));
  }

  return (
    <SettingsContext.Provider value={{
      settings, lightThemeId: settings.lightThemeId, storageError, currentTheme,
      setTheme, updateSetting, resetSettings: () => setSettings({ ...defaults }),
    }}>
      {children}
    </SettingsContext.Provider>
  );
}

export function useSettings() {
  const context = useContext(SettingsContext);
  if (!context) throw new Error('useSettings must be used within a SettingsProvider');
  return context;
}
