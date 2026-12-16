import { BookOpen, Building2, ChevronDown, Settings2 } from 'lucide-react';
// 紧凑版 workspace 切换器，专给 CEO / Minutes 等独立原型壳用。
// 与 WorkspaceSwitcher 区别：去掉用户信息/退出/会话过期等大块内容，只留切换 + 管理入口。
// 视觉默认 ghost 风格，适配深/浅两种主题。
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { mutateCache } from '../hooks/useSWRConfig';
import { useViewCache } from '../shared/viewCache';
import { openWelcomeGuide } from './FirstLoginGuide';

type Tone = 'light' | 'dark';

interface Props {
  tone?: Tone;
  size?: 'sm' | 'xs';
  beforeManage?: () => boolean;
}

export function WorkspacePill({ tone = 'light', size = 'sm', beforeManage }: Props) {
  const { user, currentWorkspace, workspaces, switchWorkspace } = useAuth();
  const viewCache = useViewCache();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  function dismiss(event: React.KeyboardEvent) {
    if (!open || event.key !== 'Escape') return;
    event.stopPropagation();
    setOpen(false);
    wrapperRef.current?.querySelector('button')?.focus();
  }

  if (!user) return null;

  async function onSwitch(wsId: string) {
    if (wsId === currentWorkspace?.id) {
      setOpen(false);
      return;
    }
    try {
      setBusy(true);
      await switchWorkspace(wsId);
      setOpen(false);
      viewCache?.clear();
      await mutateCache(() => true);
    } finally {
      setBusy(false);
    }
  }

  const label = currentWorkspace?.name ?? '未选择';

  return (
    <div ref={wrapperRef} className="mf-workspace" data-tone={tone} onKeyDown={dismiss}>
      <button
        type="button"
        className="mf-ws-trigger" data-size={size}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`切换工作区，当前为${label}`}
        title={`当前工作区 · ${label}`}
      >
        <Building2 size={15} />
        <span>{currentWorkspace?.name || '未选择'}</span>
        <ChevronDown size={13} />
      </button>
      {open && (
        <div className="mf-ws-panel">
          <div
            style={{
              padding: '6px 10px',
              fontSize: 10,
              color: 'var(--ui-ink-3)',
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: 0.5,
            }}
          >
            您的工作区
          </div>
          {workspaces.length === 0 && (
            <div style={{ padding: '8px 10px', fontSize: 12, color: 'var(--ui-ink-3)' }}>暂无工作区</div>
          )}
          {workspaces.map((ws) => {
            const active = ws.id === currentWorkspace?.id;
            return (
              <button
                key={ws.id}
                disabled={busy}
                onClick={() => onSwitch(ws.id)}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '7px 10px',
                  background: active ? 'var(--ui-accent-soft)' : 'transparent',
                  border: 'none',
                  borderRadius: 5,
                  fontSize: 12.5,
                  color: 'var(--ui-ink)',
                  cursor: busy ? 'not-allowed' : 'pointer',
                  textAlign: 'left',
                }}
                onMouseEnter={(e) => {
                  if (!active) e.currentTarget.style.background = 'var(--ui-muted)';
                }}
                onMouseLeave={(e) => {
                  if (!active) e.currentTarget.style.background = 'transparent';
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ width: 12, color: 'var(--ui-accent)' }}>{active ? '✓' : ''}</span>
                  <span style={{ fontWeight: 500 }}>{ws.name}</span>
                </span>
                <span style={{ fontSize: 10, color: 'var(--ui-ink-3)' }}>{{ owner: '所有者', admin: '管理员', member: '成员' }[ws.role]}</span>
              </button>
            );
          })}

          <div style={{ borderTop: '1px solid var(--ui-line)', margin: '4px 0' }} />

          <button
            onClick={() => {
              if (beforeManage && !beforeManage()) return;
              setOpen(false);
              navigate('/settings/workspaces');
            }}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '7px 10px',
              background: 'transparent',
              border: 'none',
              borderRadius: 5,
              fontSize: 12,
              color: 'var(--ui-ink-2)',
              cursor: 'pointer',
              textAlign: 'left',
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--ui-muted)')}
            onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
          >
            <Settings2 size={14} /> 管理工作区
          </button>
          <button
            onClick={() => {
              setOpen(false);
              openWelcomeGuide();
            }}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '7px 10px',
              background: 'transparent',
              border: 'none',
              borderRadius: 5,
              fontSize: 12,
              color: 'var(--ui-ink-2)',
              cursor: 'pointer',
              textAlign: 'left',
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--ui-muted)')}
            onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
          >
            <BookOpen size={14} /> 入门引导
          </button>
        </div>
      )}
    </div>
  );
}
