import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Archive, ArrowLeft, ArrowUpRight, Bot, Check, ChevronDown, CircleCheck, Layers3,
  ListFilter, Monitor, Palette, RotateCcw, SlidersHorizontal, Users,
} from 'lucide-react';
import { WorkspacePill } from '../components/WorkspacePill';
import { useAuth } from '../contexts/AuthContext';
import { REFRESH_INTERVALS, TASK_STATUS_FILTERS, useSettings } from '../contexts/SettingsContext';
import { getThemeById, useTheme, type Theme } from '../themes';
import { PageLoading } from '../shared/WorkspaceScreen';
import './Settings.css';

const WorkerSettings = lazy(() => import('./settings/WorkerSettings').then(m => ({default:m.WorkerSettings})));
const ModelSettings = lazy(() => import('./settings/ModelSettings').then(m => ({ default: m.ModelSettings })));
const ArchiveSettings = lazy(() => import('./ArchiveSettingsSection').then(m => ({ default: m.ArchiveSettingsSection })));

function ThemeSample({ theme }: { theme: Theme }) {
  const c = theme.colors;
  const style = {
    '--sample-paper': c.surface, '--sample-ink': c.text, '--sample-line': c.border,
    '--sample-mark': c.primary, background: c.background,
  } as CSSProperties;
  return (
    <span className="pref-sample" style={style} aria-hidden="true">
      <span className="pref-sample-sheet">
        <span className="pref-sample-rail"><i /><i /><i /></span>
        <span className="pref-sample-type" style={{ fontFamily: theme.fonts.heading }}>Aa</span>
        <span className="pref-sample-lines"><i /><i /></span>
      </span>
    </span>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="pref-switch">
      <input type="checkbox" role="switch" checked={checked} aria-label={label}
        onChange={e => onChange(e.target.checked)} />
      <span aria-hidden="true" />
    </label>
  );
}

function PreferenceRow({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="pref-row">
      <div><strong>{title}</strong>{hint && <p>{hint}</p>}</div>
      {children}
    </div>
  );
}

function Preferences() {
  const { settings, updateSetting, resetSettings, storageError, lightThemeId } = useSettings();
  const { themes, currentTheme, setTheme } = useTheme();
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 2400);
    return () => clearTimeout(timer);
  }, [notice]);

  const stored = storageError ? '无法写入浏览器，仅本次有效' : notice || '自动保存在本机';
  return (
    <div className="pref-personal" onChange={() => setNotice('已保存到本机')}>
      <header className="pref-heading">
        <h2>个人偏好</h2>
        <span role="status" className="pref-storage">
          {storageError ? <Monitor size={15} /> : <CircleCheck size={15} />}{stored}
        </span>
      </header>

      <section className="pref-card pref-block" aria-labelledby="pref-appearance">
        <h3 id="pref-appearance"><Palette size={18} />界面风格</h3>
        <div className="pref-palettes" role="radiogroup" aria-label="界面风格">
          {themes.map(theme => (
            <label key={theme.id} className="pref-choice">
              <input type="radio" name="design" aria-label={theme.name} checked={currentTheme.id === theme.id}
                onChange={() => setTheme(theme.id)} />
              <ThemeSample theme={theme} />
              <span className="pref-choice-label">{theme.name}
                {currentTheme.id === theme.id && <Check size={15} strokeWidth={2.5} aria-hidden="true" />}
              </span>
            </label>
          ))}
        </div>
        <PreferenceRow title="跟随系统外观"
          hint={`浅色使用「${getThemeById(lightThemeId).name}」，深色使用「科技」。`}>
          <Toggle label="跟随系统外观" checked={settings.theme === 'system'}
            onChange={enabled => updateSetting('theme', enabled ? 'system' : currentTheme.isDark ? 'dark' : 'light')} />
        </PreferenceRow>
      </section>

      <section className="pref-card pref-block" aria-labelledby="pref-tasks">
        <h3 id="pref-tasks"><ListFilter size={18} />任务列表</h3>
        <PreferenceRow title="默认筛选" hint="下次进入任务列表时应用。">
          <span className="pref-select">
            <select aria-label="默认筛选" value={settings.defaultFilter}
              onChange={e => updateSetting('defaultFilter', e.target.value)}>
              {TASK_STATUS_FILTERS.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
            </select>
            <ChevronDown size={15} aria-hidden="true" />
          </span>
        </PreferenceRow>
        <PreferenceRow title="自动刷新" hint="仅在中枢、仪表盘和任务列表打开时更新。">
          <Toggle label="自动刷新" checked={settings.autoRefresh}
            onChange={value => updateSetting('autoRefresh', value)} />
        </PreferenceRow>
        {settings.autoRefresh && <PreferenceRow title="刷新间隔">
          <span className="pref-select">
            <select aria-label="刷新间隔" value={settings.refreshInterval}
              onChange={e => updateSetting('refreshInterval', Number(e.target.value))}>
              {REFRESH_INTERVALS.map(seconds => <option key={seconds} value={seconds}>
                {seconds < 60 ? seconds + ' 秒' : seconds / 60 + ' 分钟'}
              </option>)}
            </select>
            <ChevronDown size={15} aria-hidden="true" />
          </span>
        </PreferenceRow>}
      </section>

      {confirming ? (
        <div role="group" aria-label="确认恢复本机偏好" className="pref-confirm">
          <p>恢复本机的主题和任务偏好？模型服务和文档归档配置会保留。</p>
          <button className="pref-button" type="button" onClick={() => setConfirming(false)}>取消</button>
          <button className="pref-button is-primary" type="button" aria-label="确认恢复默认" onClick={() => {
            resetSettings();
            setNotice('已恢复本机默认设置');
            setConfirming(false);
          }}>确认恢复</button>
        </div>
      ) : (
        <button type="button" className="pref-reset" aria-label="恢复本机默认设置" onClick={() => setConfirming(true)}>
          <RotateCcw size={14} />恢复默认设置
        </button>
      )}
    </div>
  );
}

// 第一次进入才挂载管理面板。切换分区保留草稿，切换用户或权限时卸载。
function VisitedPanel({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(active);
  useEffect(() => { if (active) setVisited(true); }, [active]);
  if (!visited && !active) return null;
  return <div hidden={!active}><Suspense fallback={<PageLoading />}>{children}</Suspense></div>;
}

export function Settings() {
  const { user, currentWorkspace } = useAuth();
  const { currentTheme } = useTheme();
  const [params] = useSearchParams();
  const panel = params.get('section');
  const section = panel === 'models' || ((panel === 'archive' || panel === 'workers') && user?.isSuperAdmin) ? panel : 'personal';
  const content = useRef<HTMLElement>(null);
  const hasDraft = () => !!content.current?.querySelector('[data-dirty="true"]');
  const canLeave = () => !hasDraft() || window.confirm('还有未保存的设置。离开将丢弃这些修改，确定离开吗？');
  function onLeave(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!canLeave()) event.preventDefault();
  }
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasDraft()) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, []);
  const nav = [
    { id: 'personal', label: '个人偏好', icon: SlidersHorizontal },
    { id: 'models', label: '模型服务', icon: Bot },
    ...(user?.isSuperAdmin ? [{ id: 'archive', label: '文档归档', icon: Archive }, { id:'workers', label:'节点与调度', icon:Monitor }] : []),
  ];
  return (
    <div className="prefs" data-palette={currentTheme.id}>
      <header className="pref-top">
        <div className="pref-container">
          <Link className="pref-home" to="/" onClick={onLeave}><ArrowLeft size={16} />返回中枢</Link>
          <h1>设置</h1>
          <WorkspacePill beforeManage={canLeave} tone={currentTheme.isDark ? 'dark' : 'light'} />
        </div>
      </header>
      <div className="pref-container pref-layout">
        <nav aria-label="设置分区" className="pref-nav">
          <div className="pref-sections">
            {nav.map(({ id, icon: Icon, label }) => (
              <Link key={id} to={id === 'personal' ? '/settings' : '/settings?section=' + id}
                aria-current={section === id ? 'page' : undefined}>
                <Icon size={17} aria-hidden="true" />{label}
              </Link>
            ))}
          </div>
          <div className="pref-workspaces">
            <Link to="/settings/workspaces" onClick={onLeave}><Layers3 size={16} />工作区管理<ArrowUpRight size={14} /></Link>
            {currentWorkspace && (
              <Link onClick={onLeave} to={'/settings/workspaces/' + encodeURIComponent(currentWorkspace.id)}>
                <Users size={16} />成员与推送<ArrowUpRight size={14} />
              </Link>
            )}
          </div>
        </nav>
        <main className="pref-content" key={user?.id} ref={content}>
          {section === 'personal' && <Preferences />}
          {section === 'workers' && user?.isSuperAdmin && <Suspense fallback={<PageLoading />}><WorkerSettings key={currentWorkspace?.id}/></Suspense>}
          <VisitedPanel active={section === 'models'}><ModelSettings /></VisitedPanel>
          {user?.isSuperAdmin && <VisitedPanel active={section === 'archive'}><ArchiveSettings /></VisitedPanel>}
        </main>
      </div>
    </div>
  );
}
