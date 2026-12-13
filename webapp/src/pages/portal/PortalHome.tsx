// PortalHome — 登录后中枢大厅（基于 WHY.md v2.0「第二大脑 + 参谋部」内核）
// 支持 4 套真正改变空间架构与视觉语言的实装方案实时切换：
//   01 dossier  · 首席参谋案头（宣纸青黛 × 朱砂批注）
//   02 spine    · 时间复利星轨（冷钛银灰 × 琥珀异常灯）
//   03 command  · 深海指挥台（深松夜墨 × 磨砂铜金 × 翡翠微光）
//   04 cadence  · 三幕剧场（清水灰泥 × 枯山水墨 × 晨昼暮天光）

import { ChevronDown, PanelsTopLeft, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useTasks } from '../../contexts/TasksContext';
import { WorkspacePill } from '../../components/WorkspacePill';
import { PortalCommandPalette } from './PortalCommandPalette';
import {
  LAYOUT_STORAGE_KEY,
  PORTAL_LAYOUTS,
  PORTAL_SHORTCUTS,
  getTimeContext,
  resolveInitialLayout,
  type PortalLayoutId,
} from './portalShared';
import { usePortalBriefing } from './usePortalBriefing';
import { LayoutDossier, type PortalLayoutProps } from './LayoutDossier';
import { LayoutSpine } from './LayoutSpine';
import { LayoutCommand } from './LayoutCommand';
import { LayoutCadence } from './LayoutCadence';
import './portal.css';

export function PortalHome() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, currentWorkspace, logout } = useAuth();
  const { tasks } = useTasks();

  const [layoutId, setLayoutId] = useState<PortalLayoutId>(() =>
    resolveInitialLayout(searchParams.get('layout') ?? searchParams.get('style')),
  );

  const activeMeta = useMemo(
    () => PORTAL_LAYOUTS.find((l) => l.id === layoutId) ?? PORTAL_LAYOUTS[0],
    [layoutId],
  );

  const selectLayout = (next: PortalLayoutId) => {
    setLayoutId(next);
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
    if (searchParams.has('layout') || searchParams.has('style')) {
      const p = new URLSearchParams(searchParams);
      p.delete('style');
      p.set('layout', next);
      setSearchParams(p, { replace: true });
    }
  };

  const [cmdOpen, setCmdOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);

  const briefing = usePortalBriefing(currentWorkspace?.id);
  const timeCtx = useMemo(() => getTimeContext(), []);

  // 全局快捷键：⌘K 打开直达面板；1–5 速跳空间；T 循环切换 4 套布局
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') setUserMenuOpen(false);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setUserMenuOpen(false);
        setCmdOpen((v) => !v);
        return;
      }
      if (cmdOpen || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (Object.hasOwn(PORTAL_SHORTCUTS, e.key)) navigate(PORTAL_SHORTCUTS[e.key]);
      else if (e.key.toLowerCase() === 't') {
        const idx = PORTAL_LAYOUTS.findIndex((s) => s.id === layoutId);
        const next = PORTAL_LAYOUTS[(idx + 1) % PORTAL_LAYOUTS.length].id;
        selectLayout(next);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cmdOpen, navigate, layoutId]);

  useEffect(() => {
    if (!userMenuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [userMenuOpen]);

  const activeTasksCount = useMemo(
    () => tasks.filter((t) => !t.is_hidden && !['completed', 'failed', 'cancelled'].includes(t.status)).length,
    [tasks],
  );

  const displayName = user?.name?.trim() || user?.email?.split('@')[0] || '';

  const layoutProps: PortalLayoutProps = {
    briefing,
    activeTasksCount,
    totalTasksCount: tasks.filter(t => !t.is_hidden).length,
    displayName,
    workspaceName: currentWorkspace?.name,
    greeting: timeCtx.greeting,
    dateStamp: timeCtx.dateStamp,
    dateStampCn: timeCtx.dateStampCn,
    weekNo: timeCtx.weekNo,
    defaultAct: timeCtx.defaultAct,
    onOpenCommand: () => setCmdOpen(true),
  };

  return (
    <div className="portal-atlas" data-layout={layoutId}>
      <PortalCommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        recentMeetings={briefing.recentMeetings}
      />

      <header className="portal-topbar">
        <div className="portal-topbar-inner">
          <div className="portal-brand">
            <div className="portal-crest">墨</div>
            <div className="portal-brand-title">墨凡笔记</div>
            <WorkspacePill tone={activeMeta.darkChrome ? 'dark' : 'light'} size="xs" />
          </div>
          <div className="portal-topbar-right">
            <label className="portal-layout" title={activeMeta.shortDesc + '（快捷键 T）'}>
              <PanelsTopLeft size={16} />
              <span>{activeMeta.label}</span>
              <ChevronDown size={13} />
              <select aria-label="切换中枢布局" value={layoutId} onChange={e => selectLayout(e.target.value as PortalLayoutId)}>
                {PORTAL_LAYOUTS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
            <button type="button" className="portal-search-trigger" onClick={() => setCmdOpen(true)}
              title="快捷导航 (⌘K)" aria-label="搜索页面或近期会议">
              <Search size={17} />
              <span className="portal-search-label">搜索页面或会议</span>
              <span className="portal-kbd">⌘ K</span>
            </button>

            <div ref={userMenuRef} style={{ position: 'relative' }}>
              <button
                type="button"
                className="portal-user-btn" aria-label="账户菜单" aria-expanded={userMenuOpen}
                onClick={() => setUserMenuOpen((v) => !v)}
              >
                <span className="portal-user-avatar">
                  {(displayName[0] || 'U').toUpperCase()}
                </span>
                <span
                  className="portal-user-name"
                  style={{ maxWidth: 88, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                >
                  {displayName || '账户'}
                </span>
              </button>

              {userMenuOpen && (
                <div className="portal-user-menu">
                  {user?.email && (
                    <div
                      style={{
                        padding: '8px 10px',
                        borderBottom: '1px solid var(--p-line-2)',
                        marginBottom: 4,
                      }}
                    >
                      <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--p-ink)' }}>
                        {displayName}
                      </div>
                      <div
                        style={{
                          fontFamily: 'var(--p-mono)',
                          fontSize: 10,
                          color: 'var(--p-ink-4)',
                          marginTop: 2,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {user.email}
                      </div>
                    </div>
                  )}
                  {[
                    { label: '工作区管理', to: '/settings/workspaces' },
                    { label: '系统设置', to: '/settings' },
                    { label: '通知中心', to: '/notifications' },
                  ].map((it) => (
                    <button
                      key={it.to}
                      type="button"
                      className="portal-user-menu-btn"
                      onClick={() => {
                        setUserMenuOpen(false);
                        navigate(it.to);
                      }}
                    >
                      {it.label}
                    </button>
                  ))}
                  <div style={{ height: 1, background: 'var(--p-line-2)', margin: '4px 0' }} />
                  <button
                    type="button"
                    className="portal-user-menu-btn is-danger"
                    onClick={async () => {
                      setUserMenuOpen(false);
                      await logout();
                      navigate('/login', { replace: true });
                    }}
                  >
                    退出登录
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      <main className="portal-container">
        {layoutId === 'dossier' && <LayoutDossier {...layoutProps} />}
        {layoutId === 'spine' && <LayoutSpine {...layoutProps} />}
        {layoutId === 'command' && <LayoutCommand {...layoutProps} />}
        {layoutId === 'cadence' && <LayoutCadence {...layoutProps} />}
      </main>
    </div>
  );
}

export default PortalHome;
