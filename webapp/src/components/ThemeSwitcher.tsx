import { useEffect, useRef } from 'react';
import { Check, X } from 'lucide-react';
import { themes, type Theme, type ThemeId } from '../themes';
import './ThemeSwitcher.css';

interface ThemeSwitcherProps {
  isOpen: boolean;
  onClose: () => void;
  currentTheme: Theme;
  onThemeChange: (themeId: ThemeId) => void;
}

export function ThemeSwitcher({ isOpen, onClose, currentTheme, onThemeChange }: ThemeSwitcherProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!isOpen || !element) return;
    element.showModal();
    element.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus();
    return () => element.close();
  }, [isOpen]);

  if (!isOpen) return null;
  return (
    <dialog ref={dialog} className="mf-themes" aria-labelledby="theme-heading" onCancel={onClose}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div>
        <header>
          <h2 id="theme-heading">界面主题</h2>
          <button type="button" aria-label="关闭主题选择" onClick={onClose}><X size={18} /></button>
        </header>
        {themes.map(theme => (
          <button key={theme.id} type="button" className="mf-theme-option" aria-pressed={currentTheme.id === theme.id}
            onClick={() => { onThemeChange(theme.id); onClose(); }}>
            <span className="mf-theme-sample" aria-hidden="true" style={{
              background: theme.colors.background, color: theme.colors.text, borderLeftColor: theme.colors.primary,
            }}>Aa</span>
            <span>{theme.name}<small>{theme.description}</small></span>
            {theme.id === currentTheme.id && <Check size={18} />}
          </button>
        ))}
      </div>
    </dialog>
  );
}
