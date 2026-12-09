import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';

const OPEN_EVENT = 'cp:open-welcome';

/** 给其他组件 (例如顶栏下拉菜单) 用的: 唤起欢迎引导 */
export function openWelcomeGuide() {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT));
}

/**
 * 入门引导（不再自动弹出）:
 * - 只从固定入口唤起：各壳右上角工作区胶囊 (WorkspacePill) → "入门引导"，
 *   或主站顶栏工作区菜单 (WorkspaceSwitcher) → "查看入门引导"（派发 cp:open-welcome 事件）
 * - 以浮层卡片显示在右上角，不占文档流、不推挤页面内容；点 ✕ / 遮罩 / 任一按钮即关闭
 * - 引导用户进 /settings/workspaces 验证默认 ws / 进 /admin/users 创建团队成员
 */
export function FirstLoginGuide() {
  const { user, currentWorkspace } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const handler = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, handler);
    return () => window.removeEventListener(OPEN_EVENT, handler);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!user || user.mustChangePassword || !open) return null;

  const dismiss = () => setOpen(false);
  const go = (path: string) => { setOpen(false); navigate(path); };

  return (
    <>
    <div style={backdropStyle} onClick={dismiss} aria-hidden="true" />
    <div style={bannerStyle} role="dialog" aria-label="入门引导">
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, flex: 1 }}>
        <div style={iconStyle}>👋</div>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: '#0f172a', marginBottom: 4 }}>
            欢迎使用内容生产流水线，{user.name}！
          </div>
          <div style={{ fontSize: 13, color: '#475569', lineHeight: 1.6 }}>
            你当前所在工作区:&nbsp;
            <strong>{currentWorkspace?.name || '未选择'}</strong>
            （{currentWorkspace?.role || '—'}）。
            建议接下来:
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
            <button onClick={() => go('/settings/workspaces')} style={primaryBtn}>
              管理工作区
            </button>
            {user.isSuperAdmin && (
              <>
                <button onClick={() => go('/admin/users')} style={ghostBtn}>
                  创建团队成员
                </button>
                <button onClick={() => go('/admin/audit')} style={ghostBtn}>
                  查看审计日志
                </button>
              </>
            )}
            <button onClick={() => go('/')} style={ghostBtn}>开始用</button>
          </div>
        </div>
        <button onClick={dismiss} style={closeBtn} title="关闭">✕</button>
      </div>
    </div>
    </>
  );
}

const backdropStyle: React.CSSProperties = {
  position: 'fixed', inset: 0, zIndex: 9998, background: 'rgba(15,23,42,0.18)',
};
const bannerStyle: React.CSSProperties = {
  position: 'fixed',
  top: 12,
  right: 12,
  zIndex: 9999,
  width: 'min(440px, calc(100vw - 24px))',
  boxShadow: '0 12px 32px rgba(15,23,42,0.18)',
  padding: '14px 16px',
  background: 'linear-gradient(135deg, #eff6ff 0%, #ede9fe 100%)',
  border: '1px solid #c7d2fe',
  borderRadius: 10,
  display: 'flex',
};
const iconStyle: React.CSSProperties = {
  width: 36, height: 36, borderRadius: '50%',
  background: 'white', border: '1px solid #c7d2fe',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  fontSize: 18, flexShrink: 0,
};
const primaryBtn: React.CSSProperties = {
  padding: '6px 14px', background: '#3b82f6', color: 'white',
  border: 'none', borderRadius: 6, fontSize: 13, fontWeight: 500, cursor: 'pointer',
};
const ghostBtn: React.CSSProperties = {
  padding: '6px 14px', background: 'white', color: '#475569',
  border: '1px solid #cbd5e1', borderRadius: 6, fontSize: 13, cursor: 'pointer',
};
const closeBtn: React.CSSProperties = {
  background: 'transparent', border: 'none', cursor: 'pointer',
  fontSize: 16, color: '#94a3b8', padding: 4, alignSelf: 'flex-start',
};
