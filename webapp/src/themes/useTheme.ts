import { useSettings } from '../contexts/SettingsContext';
import { themes } from './config';

export function useTheme() {
  const { currentTheme, setTheme } = useSettings();
  return { currentTheme, setTheme, themes, isReady: true };
}
