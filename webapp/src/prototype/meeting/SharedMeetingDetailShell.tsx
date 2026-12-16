// SharedMeetingDetailShell — /meeting/shared/:token/detail/{a,b,c}
// 与 MeetingDetailShell 结构完全一致，但：
//   · 通过 share_token 公开 API 取数（无需登录）
//   · 隐藏「返回库」按钮、「分享」按钮、Mock 开关

import { Suspense, useState, useEffect } from 'react';
import { NavLink, Outlet, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { MonoMeta } from './_atoms';
import { meetingNotesApi } from '../../api/meetingNotes';
import { useAuth } from '../../contexts/AuthContext';
import { ContentSkeleton } from '../../shared/LoadingFrame';
import { PageLoading } from '../../shared/WorkspaceScreen';
import { preloadMeetingDetailTab } from '../../apps/meeting/preload';
import { useIsMobile } from '../../shared/useIsMobile';
import { ImportConfirm, importErrorMessage } from './ImportConfirm';
import './_tokens.css';
import './meetingMobile.css';

export type MeetingShellContext = {
  shellTitle: string;
  meetingDetail: any | null;
  detailState: 'loading' | 'ok' | 'error' | 'skipped';
  health: any | null;
};

export function useMeetingShellTitleShared(fallback?: string): string {
  const ctx = useOutletContext<MeetingShellContext | undefined>();
  return ctx?.shellTitle ?? fallback ?? '';
}

export function useMeetingDetailShared(): { detail: any | null; state: 'loading' | 'ok' | 'error' | 'skipped' } {
  const ctx = useOutletContext<MeetingShellContext | undefined>();
  return { detail: ctx?.meetingDetail ?? null, state: ctx?.detailState ?? 'skipped' };
}

const views = [
  // P6.17：分享页只读，不显示「核」
  { to: 'a', label: '读 · 议题与纪要', mobileLabel: '读', sub: '议题脉络、决策、行动与风险' },
  { to: 'b', label: '析 · 分歧与人物', mobileLabel: '析', sub: '张力、共识与分歧、人物、情绪' },
];

export function SharedMeetingDetailShell() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const { user, currentWorkspace } = useAuth();
  const isMobile = useIsMobile();

  const [apiTitle, setApiTitle] = useState<string | null>(null);
  const [apiDate, setApiDate] = useState<string | null>(null);
  const [apiDetail, setApiDetail] = useState<any | null>(null);
  const [apiHealth, setApiHealth] = useState<any | null>(null);
  const [apiState, setApiState] = useState<'loading' | 'ok' | 'error' | 'skipped'>('loading');
  const [meetingId, setMeetingId] = useState<string>('');
  const [showImport, setShowImport] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [sharedRunSource, setSharedRunSource] = useState<{ runId?: string; state?: string } | null>(null);
  const [triggering, setTriggering] = useState(false);

  const onImport = async () => {
    if (importing) return;
    setImporting(true);
    setImportError(null);
    try {
      const r = await meetingNotesApi.importSharedMeeting(token);
      navigate(`/meeting/${r.meetingId}/a`);
    } catch (e: any) {
      setImportError(importErrorMessage(e));
      setImporting(false);
    }
  };

  const handleStartAnalysis = async () => {
    if (!meetingId || triggering) return;
    setTriggering(true);
    try {
      const res = await meetingNotesApi.enqueueRun({
        scope: { kind: 'meeting', id: meetingId },
        axis: 'all',
        preset: 'standard',
        triggeredBy: 'manual',
      });
      if (res.ok) {
        setSharedRunSource({ runId: res.runId ?? '', state: 'queued' });
      }
    } finally {
      setTriggering(false);
    }
  };

  useEffect(() => {
    if (!token) { setApiState('error'); return; }
    let cancelled = false;
    setApiState('loading');
    setApiDetail(null);
    setApiTitle(null);
    setApiDate(null);
    // The authenticated shell also loads A once: all three variants consume its complete sections.
    meetingNotesApi.getSharedMeeting(token, 'A')
      .then((res: any) => {
        if (cancelled) return;
        const m = res?.meeting ?? {};
        setMeetingId(m.meetingId ?? '');
        if (m.title) setApiTitle(String(m.title));
        if (m.date) setApiDate(String(m.date).slice(0, 10));
        setSharedRunSource(m.runSource ?? null);
        // Variants 读 data.analysis 才是真正内容; 内部 /meetings/:id/detail 返回
        // { analysis: {...} }, 而 /shared/:token 把 meeting body 摊平为 res.meeting.
        // 这里包一层对齐, 让 SharedMeetingDetail 的 C 视图复用同一个 Variants.
        setApiDetail({ analysis: { ...m, personNames: res?.presentation?.personNames,
          participantReview: res?.presentation?.participantReview }, shared: true, presentation: res?.presentation });
        setApiHealth(res?.health ?? null);  // C 视图情绪温度曲线 / 顶部 4 徽章用
        setApiState('ok');
      })
      .catch(() => { if (!cancelled) setApiState('error'); });
    return () => { cancelled = true; };
  }, [token]);

  const effectiveTitle = apiTitle ?? (apiState === 'loading' ? '加载中…' : '—');

  if (apiState === 'error') {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh' }}>
        <p style={{ color: 'var(--ink-3)', fontFamily: 'var(--serif)', fontSize: 15 }}>链接无效或已过期</p>
      </div>
    );
  }

  const viewTabsRow = (
    <div style={{
      display: 'flex', gap: 2, border: '1px solid var(--line)',
      borderRadius: 6, padding: 3, background: 'var(--paper-2)',
      ...(isMobile ? { width: '100%' } : { flexShrink: 0 }),
    }}>
      {views.map((v) => (
        <NavLink
          key={v.to}
          to={v.to}
          title={v.sub}
          onMouseEnter={() => { void preloadMeetingDetailTab(v.to); }}
          onFocus={() => { void preloadMeetingDetailTab(v.to); }}
          style={({ isActive }) => ({
            padding: isMobile ? '6px 0' : '5px 12px',
            borderRadius: 4, fontSize: isMobile ? 12 : 12.5,
            fontFamily: 'var(--sans)', textDecoration: 'none',
            whiteSpace: 'nowrap',
            fontWeight: isActive ? 600 : 450,
            background: isActive ? 'var(--ink)' : 'transparent',
            color: isActive ? 'var(--paper)' : 'var(--ink-2)',
            ...(isMobile ? { flex: 1, textAlign: 'center' } : {}),
          })}
        >
          {isMobile ? v.mobileLabel : v.label}
        </NavLink>
      ))}
    </div>
  );

  return (
    <div
      className="meeting-proto"
      style={{
        display: 'flex', flexDirection: 'column', minHeight: '100vh',
        width: '100%', maxWidth: '100vw', overflowX: 'hidden',
      }}
    >
      {/* Top bar — responsive two-row layout on mobile matching MeetingDetailShell */}
      <header style={{
        position: 'sticky', top: 0, zIndex: 10,
        background: 'var(--paper)',
        borderBottom: '1px solid var(--line-2)',
        padding: isMobile ? '10px 14px' : '12px 28px',
        display: 'flex', flexDirection: 'column', gap: isMobile ? 8 : 0,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 8 : 16, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: isMobile ? 6 : 10, minWidth: 0, flex: 1 }}>
            <div style={{
              fontFamily: 'var(--serif)', fontWeight: 600,
              fontSize: isMobile ? 14 : 15,
              whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              minWidth: 0,
              maxWidth: isMobile ? '100%' : 520,
            }}>
              {effectiveTitle}
            </div>
            {apiDate && !effectiveTitle.includes(apiDate) && (
              <MonoMeta style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>{apiDate}</MonoMeta>
            )}
          </div>

          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: isMobile ? 6 : 10, flexShrink: 0 }}>
            {/* 只读分享标签 */}
            <span style={{
              display: 'inline-flex', alignItems: 'center', gap: 5,
              padding: isMobile ? '2px 7px' : '3px 9px', borderRadius: 4,
              background: 'oklch(0.95 0.03 200)', color: 'oklch(0.38 0.09 200)',
              border: '1px solid oklch(0.82 0.07 200)',
              fontFamily: 'var(--mono)', fontSize: 10.5, fontWeight: 600,
              whiteSpace: 'nowrap', flexShrink: 0,
            }}>
              <span style={{ width: 5, height: 5, borderRadius: 99, background: 'oklch(0.55 0.14 200)', flexShrink: 0 }} />
              只读分享
            </span>

            {user && (
              <button
                onClick={() => setShowImport(true)}
                title={currentWorkspace ? `复制到工作区:${currentWorkspace.name}` : '需要先选择一个工作区'}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 4,
                  padding: isMobile ? '4px 8px' : '5px 12px', borderRadius: 6, cursor: 'pointer',
                  border: '1px solid var(--line)', background: 'var(--paper-2)', color: 'var(--ink)',
                  fontFamily: 'var(--sans)', fontSize: isMobile ? 11.5 : 12, fontWeight: 500,
                  whiteSpace: 'nowrap', flexShrink: 0,
                }}
              >
                {isMobile ? '📥 导入' : '📥 添加到我的工作区'}
              </button>
            )}

            {!isMobile && viewTabsRow}
          </div>
        </div>

        {isMobile && viewTabsRow}
      </header>

      {/* 尚未成功运行时的分析启动横幅 */}
      {meetingId && apiState === 'ok' && sharedRunSource?.state !== 'succeeded' && (
        <SharedStartAnalysisBanner
          runState={sharedRunSource?.state ?? null}
          triggering={triggering}
          isMobile={isMobile}
          onStart={() => { void handleStartAnalysis(); }}
        />
      )}

      <main style={{ flex: 1, minWidth: 0, width: '100%', maxWidth: '100%', overflow: 'auto' }}>
        {apiState === 'loading' ? (
          <ContentSkeleton variant="detail" label="正在读取会议…" showBar />
        ) : (
          <div className="mf-fade-in">
            <Suspense fallback={<PageLoading variant="detail" label="正在切换纪要视图…" />}>
              <Outlet key={token} context={{
                shellTitle: effectiveTitle,
                meetingDetail: apiDetail,
                detailState: apiState,
                health: apiHealth,
              } satisfies MeetingShellContext} />
            </Suspense>
          </div>
        )}
      </main>

      {showImport && (
        <ImportConfirm
          targetWorkspaceName={currentWorkspace?.name ?? '当前工作区'}
          meetingTitle={apiTitle ?? '会议'}
          importing={importing}
          error={importError}
          onCancel={() => { setShowImport(false); setImportError(null); }}
          onConfirm={onImport}
        />
      )}
      {/* MockToggleBar 不渲染 — 分享视图不需要 */}
    </div>
  );
}

function SharedStartAnalysisBanner({
  runState,
  triggering,
  isMobile,
  onStart,
}: {
  runState: string | null;
  triggering: boolean;
  isMobile: boolean;
  onStart: () => void;
}) {
  const inProgress = runState === 'running' || runState === 'queued';
  const label =
    runState === 'running'     ? '分析进行中，请稍候…'
    : runState === 'queued'    ? '分析已排队，等待执行…'
    : runState === 'failed'    ? '上次分析失败，可重新生成'
    : runState === 'cancelled' ? '上次分析已取消，可重新生成'
    : '此素材尚未完成分析';

  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      padding: isMobile ? '7px 14px' : '7px 28px',
      background: inProgress ? 'oklch(0.96 0.04 75)' : 'oklch(0.96 0.03 250)',
      borderBottom: '1px solid var(--line-2)',
      gap: 12,
    }}>
      <span style={{
        fontFamily: 'var(--sans)', fontSize: 12,
        color: inProgress ? 'oklch(0.38 0.09 75)' : 'oklch(0.38 0.08 250)',
        display: 'flex', alignItems: 'center', gap: 6,
      }}>
        {inProgress && (
          <span style={{
            display: 'inline-block', width: 7, height: 7, borderRadius: 99,
            background: 'oklch(0.60 0.14 75)',
          }} />
        )}
        {label}
      </span>
      {!inProgress && (
        <button
          onClick={onStart}
          disabled={triggering}
          style={{
            padding: '5px 14px', borderRadius: 6, fontSize: 12.5,
            fontFamily: 'var(--sans)', fontWeight: 600, cursor: triggering ? 'wait' : 'pointer',
            border: 0,
            background: triggering ? 'var(--ink-3)' : 'var(--ink)',
            color: 'var(--paper)',
            opacity: triggering ? 0.7 : 1,
            flexShrink: 0,
          }}
        >
          {triggering ? '启动中…' : '开始分析生成'}
        </button>
      )}
    </div>
  );
}

export default SharedMeetingDetailShell;
