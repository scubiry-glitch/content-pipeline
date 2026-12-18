// MeetingDetailShell — /meeting/:id/{a,b,c} 的外层
// 顶栏显示 meeting 元数据 + A/B/C tab 切换 + 导航回库
// 真正内容由子路由 VariantEditorial / VariantThreads / VariantReview 提供

import { Suspense, useState, useEffect, useCallback, useRef } from 'react';
import { NavLink, Outlet, useMatch, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import { Icon, MonoMeta, Chip } from './_atoms';
import { BusinessMemory } from '../../shared/BusinessMemory';
import { knowledgeReturn } from '../../shared/knowledgeReturn';
import { followUpReturn } from '../../apps/meeting/today/followUpLinks';
import { meetingNotesApi, type MeetingRunMode } from '../../api/meetingNotes';
import { useForceMock } from './_mockToggle';
import { useIsMobile } from '../../shared/useIsMobile';
import { ContentSkeleton } from '../../shared/LoadingFrame';
import { PageLoading } from '../../shared/WorkspaceScreen';
import { WorkspaceAccessNotice, extractHttpStatus } from '../../shared';
import { useViewCache } from '../../shared/viewCache';
import { preloadMeetingDetailTab } from '../../apps/meeting/preload';
import { AxisVersionPanel } from './AxisVersionPanel';
import { MeetingAskProvider } from '../../apps/meeting/ask/MeetingAskProvider';
import { AskButton } from '../../apps/meeting/ask/askContext';
import './_tokens.css';
import './meetingMobile.css';
import './meeting-detail.css';
import { History, Share2, X } from 'lucide-react';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MeetingShellContext = {
  /** Title being edited in the shell top bar. Children should prefer this over their own fetch. */
  shellTitle: string;
  onScopeChange?: () => void;
  onParticipantsChange?: () => void;
  /** 完整 GET /meetings/:id/detail?view=A 响应；Variants 直接消费，不要再单独 fetch。 */
  meetingDetail: any | null;
  /** 'loading' = 还在抓; 'ok' = 已就绪; 'error' = 后端 404/异常; 'skipped' = forceMock 或非 UUID id */
  detailState: 'loading' | 'ok' | 'error' | 'skipped';
  /** R3-A · 改动一：单场会议体征（quality+necessity+affect+tension），来自 GET /meetings/:id/health */
  health: MeetingHealth | null;
  /** 最近一次 run（「核 · 质量」展示 staged 运行详情） */
  runId?: string | null;
  runMode?: string | null;
};

// R3-A · 改动一：单场会议 health 聚合（quality + necessity + affect + tension）
// 由 GET /meetings/:id/health 一次取齐 → 顶部 4 徽章 + Outlet context 透传给 A/B/C
export interface MeetingHealth {
  quality: { overall: number; dims: Array<{ id: string; label: string; score: number; note: string }>; computedAt?: string } | null;
  necessity: { verdict: 'async_ok' | 'partial' | 'needed'; suggestedDurationMin?: number; reasons?: Array<string | { k?: string; t?: string }>; computedAt?: string } | null;
  affect: {
    samples?: Array<{ t?: number; v?: number; i?: number; tag?: string }>;
    tensionPeaks?: unknown;
    insightPoints?: unknown;
    peak?: { valence: number; intensity: number; tag?: string } | null;
    computedAt?: string;
  } | null;
  tension: { peakIntensity: number; count: number };
}

export function useMeetingHealth(): MeetingHealth | null {
  const ctx = useOutletContext<MeetingShellContext | null>();
  return ctx?.health ?? null;
}

export function useMeetingShellTitle(fallback?: string): string {
  const ctx = useOutletContext<MeetingShellContext | undefined>();
  return ctx?.shellTitle ?? fallback ?? '';
}

/** Variants 通过这个 hook 拿到 Shell 一次性 fetch 的 detail 响应 + 加载状态。 */
export function useMeetingDetail(): { detail: any | null; state: 'loading' | 'ok' | 'error' | 'skipped' } {
  const ctx = useOutletContext<MeetingShellContext | undefined>();
  return { detail: ctx?.meetingDetail ?? null, state: ctx?.detailState ?? 'skipped' };
}

export function MeetingDetailShell() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const forceMock = useForceMock();
  const isMobile = useIsMobile();
  const reading = useMatch('/meeting/:id/a');
  const mobileReading = isMobile && !!reading;
  const viewCache = useViewCache();

  const [params] = useSearchParams();
  const back = knowledgeReturn(params) ?? followUpReturn(params);
  const [retry, setRetry] = useState(0);
  const refreshPeople = useRef<string>();
  const returnTo = back ? '?' + new URLSearchParams({ returnTo: back.to }) : '';

  const canUseLive = !forceMock && Boolean(id) && UUID_RE.test(id);
  const detailCacheKey = canUseLive ? `meeting:detail:${id}` : '';
  const healthCacheKey = canUseLive ? `meeting:health:${id}` : '';
  const initialDetailHit = detailCacheKey ? viewCache?.get<any>(detailCacheKey)?.data : undefined;
  const initialValidDetail = initialDetailHit?.analysis?.meetingId === id ? initialDetailHit : null;
  const initialHealthHit = healthCacheKey ? viewCache?.get<MeetingHealth | null>(healthCacheKey)?.data : undefined;

  const [apiTitle, setApiTitle] = useState<string | null>(() =>
    initialValidDetail?.analysis?.title ? String(initialValidDetail.analysis.title) : null,
  );
  const [apiState, setApiState] = useState<'loading' | 'ok' | 'error' | 'skipped'>(() =>
    !canUseLive ? 'skipped' : initialValidDetail ? 'ok' : 'loading',
  );
  const [apiErrorStatus, setApiErrorStatus] = useState<number | null>(null);
  const [apiErrorMessage, setApiErrorMessage] = useState<string | null>(null);
  /** 缓存完整 detail 响应供 Variants 通过 Outlet context 复用 — 避免子组件重复 fetch */
  const [apiDetail, setApiDetail] = useState<any | null>(() => initialValidDetail);
  /** R3-A · 改动一：单场体征 health 数据（4 徽章 + Outlet 透传） */
  const [health, setHealth] = useState<MeetingHealth | null>(() => initialHealthHit ?? null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [savingTitle, setSavingTitle] = useState(false);
  // claude-cli 模式标记 — 取自 assets.metadata.claudeSession
  const [claudeSession, setClaudeSession] = useState<{ sessionId?: string; lastResumedAt?: string; runCount?: number } | null>(
    () => initialValidDetail?.analysis?.claudeSession ?? null,
  );
  // 最近一次 run 来源（mode + model），用于 B 视图顶部展示模式标签 + hover 模型名
  const [runSource, setRunSource] = useState<{
    runId?: string;
    state?: string;
    mode?: MeetingRunMode;
    modelName?: string;
    llmCalls?: number;
    inputTokens?: number;
    outputTokens?: number;
  } | null>(() => initialValidDetail?.analysis?.runSource ?? null);
  const [triggering, setTriggering] = useState(false);

  useEffect(() => {
    if (!canUseLive) {
      setApiState('skipped');
      setApiErrorStatus(null);
      setApiErrorMessage(null);
      setApiDetail(null);
      setRunSource(null);
      setHealth(null);
      setEditingTitle(false);
      return;
    }
    // 仅复核参会人后保留当前页面，避免卸载正在执行的推荐队列。
    const keepPanel = refreshPeople.current === id;
    refreshPeople.current = undefined;
    const rawHit = retry === 0 && detailCacheKey ? viewCache?.get<any>(detailCacheKey)?.data : undefined;
    const hit = rawHit?.analysis?.meetingId === id ? rawHit : null;
    const healthHit = retry === 0 && healthCacheKey ? viewCache?.get<MeetingHealth | null>(healthCacheKey)?.data : undefined;
    if (hit) {
      setApiTitle(hit.analysis?.title ? String(hit.analysis.title) : null);
      setClaudeSession(hit.analysis?.claudeSession ?? null);
      setRunSource(hit.analysis?.runSource ?? null);
      setApiDetail(hit);
      setHealth(healthHit ?? null);
      setApiErrorStatus(null);
      setApiErrorMessage(null);
      setApiState('ok');
    } else if (!keepPanel) {
      setApiState('loading');
      setApiErrorStatus(null);
      setApiErrorMessage(null);
      setApiTitle(null);
      setApiDetail(null);
      setRunSource(null);
      setHealth(null);
    }
    setEditingTitle(false);
    let cancelled = false;
    // R3-A · 并行拉 health（顶部 4 徽章 + Outlet 透传），失败不影响主 detail 加载
    meetingNotesApi.getMeetingHealth(id)
      .then((h: MeetingHealth | null) => {
        if (cancelled) return;
        if (healthCacheKey) viewCache?.set(healthCacheKey, h);
        setHealth(h);
      })
      .catch(() => {
        if (!cancelled && !hit) setHealth(null);
      });
    // 单一 fetch — 同时供 shell 顶栏与子 Variants 消费，Variants 通过 useMeetingDetail() 读取
    meetingNotesApi.getMeetingDetail(id, 'A')
      .then((r: any) => {
        if (cancelled) return;
        if (r?.analysis?.meetingId !== id) {
          if (!hit) setApiState('error');
          return;
        }
        if (detailCacheKey) viewCache?.set(detailCacheKey, r);
        const a = r.analysis;
        if (a.title) setApiTitle(String(a.title));
        setClaudeSession(a.claudeSession ?? null);
        setRunSource(a.runSource ?? null);
        setApiDetail(r ?? null);
        setApiState('ok');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const body = (err as {body?:{code?:string;canonicalMeetingId?:string}})?.body;
        const target = body?.canonicalMeetingId;
        if (extractHttpStatus(err) === 404 && body?.code === 'MEETING_NOT_FOUND' && target && UUID_RE.test(target) && target !== id) {
          navigate(window.location.pathname.replace('/meeting/' + id, '/meeting/' + target) + window.location.search, {replace:true});
          return;
        }
        if (hit) return;
        setRunSource(null);
        setApiDetail(null);
        setApiErrorStatus(extractHttpStatus(err));
        setApiErrorMessage(err instanceof Error ? err.message : null);
        setApiState('error');
      });
    return () => { cancelled = true; };
  }, [id, canUseLive, retry, viewCache, detailCacheKey, healthCacheKey]);

  const effectiveTitle = apiTitle ?? (apiState === 'ok' ? '未命名会议' : apiState === 'loading' ? '加载中…' : '无法访问会议');
  const detailDate = apiDetail?.analysis?.meetingId === id ? apiDetail.analysis.date : undefined;
  const liveDate = detailDate === null ? '会议日期待确认' : String(detailDate ?? '—').slice(0, 10);

  const startEditTitle = () => {
    setTitleDraft(effectiveTitle);
    setEditingTitle(true);
  };

  const cancelEditTitle = () => {
    setEditingTitle(false);
    setTitleDraft('');
  };

  const saveTitle = async () => {
    const nextTitle = titleDraft.trim();
    if (!id || !UUID_RE.test(id) || !nextTitle) return;
    if (nextTitle === effectiveTitle) {
      cancelEditTitle();
      return;
    }
    try {
      setSavingTitle(true);
      const updated = await meetingNotesApi.updateMeeting(id, { title: nextTitle });
      const savedTitle = updated?.title ?? nextTitle;
      setApiTitle(savedTitle);
      if (detailCacheKey && apiDetail) {
        const nextDetail = { ...apiDetail, analysis: { ...apiDetail.analysis, title: savedTitle } };
        setApiDetail(nextDetail);
        viewCache?.set(detailCacheKey, nextDetail);
      }
      viewCache?.invalidate('meeting:library:');
      viewCache?.invalidate('meeting:today:');
      setEditingTitle(false);
      setTitleDraft('');
    } finally {
      setSavingTitle(false);
    }
  };

  const handleStartAnalysis = async () => {
    if (!UUID_RE.test(id) || triggering) return;
    setTriggering(true);
    try {
      const res = await meetingNotesApi.enqueueRun({
        scope: { kind: 'meeting', id },
        axis: 'all',
        preset: 'standard',
        triggeredBy: 'manual',
      });
      if (res.ok) {
        if (detailCacheKey) viewCache?.invalidate(detailCacheKey);
        setRunSource((prev) => ({ ...prev, runId: res.runId ?? '', state: 'queued', mode: 'multi-axis' }));
      }
    } finally {
      setTriggering(false);
    }
  };

  const views = [
    { to: 'a', short: '读', label: '读 · 议题与纪要', sub: '议题脉络、决策、行动与风险' },
    { to: 'b', short: '析', label: '析 · 分歧与人物', sub: '张力、共识与分歧、人物、情绪' },
    { to: 'c', short: '核', label: '核 · 复核与原文', sub: '待复核、归属审核、参会人确认、逐字原文、质量' },
  ];

  const viewTabsRow = (
    <nav className="mn-segments mn-detail-views" aria-label="纪要视图">
      {views.map(v => (
        <NavLink key={v.to} to={v.to + returnTo} title={v.sub} aria-label={v.label}
          onMouseEnter={() => { void preloadMeetingDetailTab(v.to); }}
          onFocus={() => { void preloadMeetingDetailTab(v.to); }}>
          {isMobile ? v.short : v.label}
        </NavLink>
      ))}
    </nav>
  );

  if (!forceMock && (!UUID_RE.test(id) || apiState === 'error')) return (
    <main className="meeting-proto" style={{ minHeight: '100vh', background: 'var(--paper)' }}>
      <WorkspaceAccessNotice
        kind="meeting"
        resourceId={id}
        resourceLabel="会议"
        httpStatus={!UUID_RE.test(id) ? 404 : apiErrorStatus}
        fallbackError={apiErrorMessage}
        backTo={back?.to ?? '/meeting/library'}
        backLabel={back?.label ?? '会议库'}
        onRetry={UUID_RE.test(id) ? () => setRetry((n) => n + 1) : undefined}
      />
    </main>
  );

  return (
    <MeetingAskProvider meetingId={id} meetingTitle={String(effectiveTitle ?? '')} enabled={!forceMock && UUID_RE.test(id) && apiState === 'ok'}>
    <div
      className="meeting-proto"
      style={{
        display: 'flex', flexDirection: 'column', minHeight: '100vh',
        width: '100%', maxWidth: '100vw', overflowX: 'hidden',
      }}
    >
      <header className="mn-detail-bar">
        <div className="mn-detail-top">
          <button
            aria-label={back ? '返回' + back.label : '返回会议库'}
            onClick={() => navigate(back?.to ?? '/meeting/library')}
            className="mn-detail-back"
          >
            <Icon name="chevron" size={14} style={{ transform: 'rotate(180deg)' }} />
            {!isMobile && (back ? '返回' + back.label : '会议库')}
          </button>

          <div className="mn-detail-name" role={mobileReading ? 'heading' : undefined} aria-level={mobileReading ? 1 : undefined}>
            {apiState === 'loading' ? (
              <ContentSkeleton variant="inline" label="正在读取会议标题…" />
            ) : editingTitle ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
                <input
                  aria-label="会议标题"
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void saveTitle();
                    if (e.key === 'Escape') cancelEditTitle();
                  }}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: '5px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--line)',
                    background: 'var(--paper)',
                    color: 'var(--ink)',
                    fontFamily: 'var(--serif)',
                    fontSize: 14,
                    fontWeight: 600,
                  }}
                />
                <button
                  onClick={() => { void saveTitle(); }}
                  disabled={savingTitle || !titleDraft.trim()}
                  style={{
                    border: '1px solid var(--line)',
                    borderRadius: 6,
                    background: 'var(--paper-2)',
                    color: 'var(--ink)',
                    padding: '5px 9px',
                    cursor: savingTitle ? 'not-allowed' : 'pointer',
                    fontSize: 12,
                    opacity: savingTitle ? 0.7 : 1,
                  }}
                >
                  {savingTitle ? '…' : '保存'}
                </button>
                <button
                  aria-label="取消编辑标题"
                  onClick={cancelEditTitle}
                  disabled={savingTitle}
                  style={{
                    border: 0,
                    background: 'transparent',
                    color: 'var(--ink-3)',
                    padding: '4px 6px',
                    cursor: savingTitle ? 'not-allowed' : 'pointer',
                    fontSize: 12,
                  }}
                >
                  <X size={16} aria-hidden />
                </button>
              </div>
            ) : (
              <button
                onClick={startEditTitle}
                style={{
                  border: 0,
                  background: 'transparent',
                  padding: 0,
                  margin: 0,
                  cursor: UUID_RE.test(id) ? 'text' : 'default',
                  minWidth: 0,
                  textAlign: 'left',
                }}
                disabled={!UUID_RE.test(id)}
                title={effectiveTitle + ' · 点击编辑会议名称'}
              >
                <div style={{
                  fontFamily: 'var(--serif)', fontWeight: 600,
                  fontSize: isMobile ? 17 : 19,
                  ...(mobileReading ? { whiteSpace: 'normal', overflowWrap: 'anywhere' as const, lineHeight: 1.4 }
                    : { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }),
                  maxWidth: '100%',
                }}>
                  {effectiveTitle}
                </div>
              </button>
            )}
            {!editingTitle && liveDate && liveDate !== '—' && !effectiveTitle.includes(liveDate) && (
              <MonoMeta style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>
                {liveDate}
              </MonoMeta>
            )}
          </div>

          <div className="mn-detail-actions">
            {viewTabsRow}
            {!isMobile && <>
              {runSource?.mode === 'multi-axis' && (
                <span
                  title={`Multi-axis run · ${runSource.runId?.slice(0, 8) ?? '-'} · ${runSource.state ?? 'unknown'}\n模型: ${runSource.modelName ?? 'unknown'}`}
                  className="mn-detail-mode"
                >多轴分析</span>
              )}
              {runSource?.mode === 'api-oneshot' && (
                <span
                  title={`API Oneshot run · ${runSource.runId?.slice(0, 8) ?? '-'} · ${runSource.state ?? 'unknown'}\n模型: ${runSource.modelName ?? 'unknown'}`}
                  className="mn-detail-mode"
                >单次分析</span>
              )}
              {runSource?.mode === 'staged' && (
                <span
                  title={`Staged 分层流水线 run · ${runSource.runId?.slice(0, 8) ?? '-'} · ${runSource.state ?? 'unknown'}\n模型: ${runSource.modelName ?? 'unknown'}${runSource.llmCalls != null ? `\nLLM 调用: ${runSource.llmCalls} 次${runSource.inputTokens != null ? ` · 输入 ${runSource.inputTokens.toLocaleString()} tok` : ''}${runSource.outputTokens != null ? ` · 输出 ${runSource.outputTokens.toLocaleString()} tok` : ''}` : ''}`}
                  className="mn-detail-mode"
                >分层分析</span>
              )}
              {(claudeSession?.sessionId && (!runSource || runSource.mode === 'claude-cli')) && (
                <span
                  title={`Claude CLI session ${claudeSession.sessionId}${claudeSession.runCount ? ` · ${claudeSession.runCount} runs` : ''}${claudeSession.lastResumedAt ? ` · last ${claudeSession.lastResumedAt}` : ''}`}
                  className="mn-detail-mode"
                >Claude CLI</span>
              )}
            </>}
            <VersionsButton meetingId={id} disabled={!UUID_RE.test(id) || apiState !== 'ok'} iconOnly={isMobile} />
            <AskButton label={isMobile ? '问' : '提问'} title="就这场会提问"
              style={{ padding: '5px 12px', fontSize: 13, borderRadius: 'var(--ui-radius)', fontWeight: 600 }} />
            <ShareButton meetingId={id} disabled={!UUID_RE.test(id) || apiState !== 'ok'} iconOnly={isMobile} />
          </div>
        </div>
        {apiDetail?.analysis?.meetingId === id && apiDetail.analysis.sameAs?.canonicalMeetingId && (
          <p style={mobileReading ? { margin: '6px 0 0', fontSize: 13, color: 'var(--accent)' } : undefined}>
            {!mobileReading && '此记录还有同场会议资料。'}
            <NavLink to={'/meeting/' + encodeURIComponent(apiDetail.analysis.sameAs.canonicalMeetingId) + '/a' + returnTo}
              title={apiDetail.analysis.sameAs.canonicalTitle || undefined}>
            {mobileReading ? '查看同场资料 →' : apiDetail.analysis.sameAs.canonicalTitle || '查看主记录'}
          </NavLink></p>
        )}
        {apiDetail?.analysis?.attendanceNote && !apiDetail.analysis.participants?.length && (
          <p style={{ margin: '4px 0', fontSize: 13, color: 'var(--ink-2)', overflowWrap: 'anywhere' }}>
            参会说明（原文第 {apiDetail.analysis.attendanceNote.line} 行） {apiDetail.analysis.attendanceNote.text}
          </p>
        )}
      </header>

      {/* R3-A · 改动一：4 徽章 status bar — 决策质量 / 必要性 / 情绪峰 / 张力峰 */}
      {/* 徽章点击跳到对应视图：质量/必要性 → 核·质量，张力/情绪 → 析（P6.17）；运行详情在 核·质量 */}
      <MeetingHealthBadges health={health} basePath={`/meeting/${encodeURIComponent(id)}`} />

      {/* 尚未成功运行时的分析启动横幅 */}
      {!forceMock && UUID_RE.test(id) && apiState === 'ok' && runSource?.state !== 'succeeded' && (
        <StartAnalysisBanner
          runState={runSource?.state ?? null}
          triggering={triggering}
          onStart={() => { void handleStartAnalysis(); }}
        />
      )}

      <main style={{ flex: 1, minWidth: 0, width: '100%', maxWidth: '100%', overflow: 'auto' }}>
        {apiState === 'loading' ? (
          <ContentSkeleton variant="detail" label="正在读取会议…" showBar />
        ) : (
          <div className="mf-fade-in">
            {canUseLive && apiState === 'ok' && apiDetail?.analysis?.meetingId === id && (
              <BusinessMemory id={id} scopeId={params.get('scopeId')} />
            )}
            <Suspense fallback={<PageLoading variant="detail" label="正在切换纪要视图…" />}>
              <Outlet key={id + (forceMock ? '/demo' : '/live')} context={{
                shellTitle: effectiveTitle,
                onScopeChange: canUseLive ? () => setRetry(n => n + 1) : undefined,
                onParticipantsChange: canUseLive ? () => {
                  refreshPeople.current = id;
                  setRetry(n => n + 1);
                } : undefined,
                meetingDetail: apiDetail,
                detailState: apiState,
                health,
                runId: runSource?.runId ?? null,
                runMode: runSource?.mode ?? null,
              } satisfies MeetingShellContext} />
            </Suspense>
          </div>
        )}
      </main>
    </div>
    </MeetingAskProvider>
  );
}

// R3-A · 改动一：单场会议 health 4 徽章
// 决策质量 / 必要性 / 情绪峰 / 张力峰；点击徽章 → 当前视图内对应 anchor 的平滑滚动
function MeetingHealthBadges({ health, basePath }: {
  health: MeetingHealth | null;
  basePath: string;
}) {
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const quality = health?.quality?.overall;
  const verdict = health?.necessity?.verdict;
  const valence = health?.affect?.peak?.valence;
  const tension = health?.tension;
  const verdicts = { async_ok: '本可异步', partial: '部分必要', needed: '确有必要' };

  if (quality == null && !verdict && valence == null && !tension?.count && !tension?.peakIntensity) return null;
  const go = (target: 'quality' | 'tension' | 'affect') => {
    navigate(target === 'quality' ? `${basePath}/c?tab=quality` : `${basePath}/b?view=${target}`);
  };

  return (
    <div className="mn-health" role="group" aria-label="会议体征">
      {quality != null && (
        <button type="button" onClick={() => go('quality')} title="决策质量 · 核对评分">
          质量 {quality.toFixed(2)}
        </button>
      )}
      {verdict && (
        <button type="button" onClick={() => go('quality')} title="查看会议必要性评估">
          {isMobile ? verdicts[verdict] : '必要性 · ' + verdicts[verdict]}
        </button>
      )}
      {valence != null && (
        <button type="button" onClick={() => go('affect')} title="查看情绪曲线">
          {isMobile ? '情绪' : '情绪峰'} {valence > 0 ? '+' : ''}{valence.toFixed(2)}
        </button>
      )}
      {tension && (tension.count > 0 || tension.peakIntensity > 0) && (
        <button type="button" onClick={() => go('tension')} title="查看张力分析">
          {isMobile ? '张力' : '张力峰'} {tension.peakIntensity.toFixed(2)}
          {tension.count > 0 && !isMobile && <span> · {tension.count} 处</span>}
        </button>
      )}
    </div>
  );
}

// ——————————————————————————————————————————————————
// Share feature
// ——————————————————————————————————————————————————

type ShareRecord = {
  id: string;
  share_token: string;
  mode: string;
  targets: string[];
  created_at: string;
  expires_at: string | null;
};

function VersionsButton({ meetingId, disabled, iconOnly }: { meetingId: string; disabled?: boolean; iconOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        onClick={() => !disabled && setOpen(true)}
        disabled={disabled}
        className="mn-detail-action"
        aria-label="版本历史"
        title="查看版本历史和回滚"
      >
        <History size={15} aria-hidden />{!iconOnly && '版本'}
      </button>
      {open && (
        <AxisVersionPanel
          axis="all"
          scopeKind="meeting"
          scopeIdOverride={meetingId}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function ShareButton({ meetingId, disabled, iconOnly }: { meetingId: string; disabled?: boolean; iconOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      panelRef.current?.querySelector('button')?.focus();
    };
    document.addEventListener('mousedown', handler);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', handler);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div ref={panelRef} style={{ position: 'relative' }}>
      <button
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        className="mn-detail-action"
        aria-label="分享这条会议纪要"
        aria-expanded={open}
        title="分享这条会议纪要"
      >
        <Share2 size={15} aria-hidden />
        {!iconOnly && '分享'}
      </button>
      {open && (
        <div className="mn-share-panel">
          <SharePanel meetingId={meetingId} onClose={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}

function SharePanel({ meetingId, onClose: _onClose }: { meetingId: string; onClose: () => void }) {
  const [mode, setMode] = useState<'link' | 'targeted'>('link');
  const [emailInput, setEmailInput] = useState('');
  const [emails, setEmails] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [shares, setShares] = useState<ShareRecord[]>([]);
  const [loadingShares, setLoadingShares] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadShares = useCallback(() => {
    setLoadingShares(true);
    meetingNotesApi.listShares(meetingId)
      .then((res) => setShares(res.shares))
      .catch(() => setShares([]))
      .finally(() => setLoadingShares(false));
  }, [meetingId]);

  useEffect(() => { loadShares(); }, [loadShares]);

  const addEmail = () => {
    const e = emailInput.trim();
    if (e && !emails.includes(e)) setEmails((prev) => [...prev, e]);
    setEmailInput('');
  };

  const createShare = async () => {
    if (mode === 'targeted' && emails.length === 0) {
      setError('请至少添加一个邮箱');
      return;
    }
    setCreating(true);
    setError(null);
    try {
      await meetingNotesApi.createShare(meetingId, { mode, targets: mode === 'targeted' ? emails : [] });
      setEmails([]);
      setEmailInput('');
      loadShares();
    } catch {
      setError('创建失败，请重试');
    } finally {
      setCreating(false);
    }
  };

  const revokeShare = async (shareId: string) => {
    await meetingNotesApi.deleteShare(meetingId, shareId).catch(() => null);
    setShares((prev) => prev.filter((s) => s.id !== shareId));
  };

  const copyLink = (token: string, shareId: string) => {
    const url = `${window.location.origin}/meeting/shared/${token}`;
    void navigator.clipboard.writeText(url);
    setCopiedId(shareId);
    setTimeout(() => setCopiedId((id) => (id === shareId ? null : id)), 2000);
  };

  const sectionLabel: React.CSSProperties = {
    fontFamily: 'var(--sans)', fontSize: 11, fontWeight: 600,
    letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--ink-3)', marginBottom: 8,
  };

  return (
    <div>
      <div style={{ fontFamily: 'var(--serif)', fontWeight: 700, fontSize: 14, marginBottom: 16, color: 'var(--ink)' }}>
        分享会议纪要
      </div>

      {/* Mode toggle */}
      <div style={sectionLabel}>访问权限</div>
      <div style={{ display: 'flex', gap: 6, marginBottom: 16 }}>
        {(['link', 'targeted'] as const).map((m) => (
          <button
            key={m}
            onClick={() => setMode(m)}
            style={{
              flex: 1, padding: '7px 0', borderRadius: 6, fontSize: 12.5,
              fontFamily: 'var(--sans)', cursor: 'pointer',
              border: mode === m ? '1.5px solid var(--ink)' : '1px solid var(--line)',
              background: mode === m ? 'var(--ink)' : 'var(--paper)',
              color: mode === m ? 'var(--paper)' : 'var(--ink-2)',
              fontWeight: mode === m ? 600 : 450,
            }}
          >
            {m === 'link' ? '知道链接即可访问' : '指定人员'}
          </button>
        ))}
      </div>

      {/* Targeted: email list */}
      {mode === 'targeted' && (
        <div style={{ marginBottom: 14 }}>
          <div style={sectionLabel}>添加邮箱</div>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              type="email"
              placeholder="example@company.com"
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addEmail(); } }}
              style={{
                flex: 1, padding: '6px 10px', borderRadius: 6,
                border: '1px solid var(--line)', background: 'var(--paper)',
                fontFamily: 'var(--sans)', fontSize: 12.5, color: 'var(--ink)',
              }}
            />
            <button
              onClick={addEmail}
              style={{
                padding: '6px 12px', borderRadius: 6, fontSize: 12,
                border: '1px solid var(--line)', background: 'var(--paper-2)',
                color: 'var(--ink-2)', cursor: 'pointer',
              }}
            >
              添加
            </button>
          </div>
          {emails.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 8 }}>
              {emails.map((e) => (
                <span key={e} style={{
                  display: 'inline-flex', alignItems: 'center', gap: 4,
                  padding: '2px 8px', borderRadius: 99,
                  background: 'var(--paper-2)', border: '1px solid var(--line-2)',
                  fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--ink-2)',
                }}>
                  {e}
                  <button
                    onClick={() => setEmails((prev) => prev.filter((x) => x !== e))}
                    style={{ border: 0, background: 'transparent', cursor: 'pointer', padding: 0, color: 'var(--ink-3)', fontSize: 12, lineHeight: 1 }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {error && <p style={{ color: 'oklch(0.50 0.18 25)', fontSize: 12, marginBottom: 10 }}>{error}</p>}

      <button
        onClick={() => void createShare()}
        disabled={creating}
        style={{
          width: '100%', padding: '8px 0', borderRadius: 6,
          border: 0, background: 'var(--ink)', color: 'var(--paper)',
          fontFamily: 'var(--sans)', fontSize: 13, fontWeight: 600,
          cursor: creating ? 'wait' : 'pointer', opacity: creating ? 0.7 : 1,
          marginBottom: 20,
        }}
      >
        {creating ? '创建中…' : '创建分享链接'}
      </button>

      {/* Existing shares */}
      <div style={sectionLabel}>已有分享链接</div>
      {loadingShares ? (
        <p style={{ color: 'var(--ink-3)', fontSize: 12 }}>加载中…</p>
      ) : shares.length === 0 ? (
        <p style={{ color: 'var(--ink-3)', fontSize: 12 }}>暂无</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {shares.map((s) => (
            <div key={s.id} style={{
              display: 'flex', alignItems: 'center', gap: 8,
              padding: '8px 10px', borderRadius: 7,
              background: 'var(--paper-2)', border: '1px solid var(--line-2)',
            }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontFamily: 'var(--sans)', fontSize: 12, color: 'var(--ink-2)' }}>
                  {s.mode === 'targeted' ? `指定人员 (${(s.targets ?? []).length} 人)` : '知道链接即可访问'}
                </div>
                <div style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--ink-3)', marginTop: 2 }}>
                  {new Date(s.created_at).toLocaleDateString('zh-CN')}
                  {s.expires_at && ` · 过期 ${new Date(s.expires_at).toLocaleDateString('zh-CN')}`}
                </div>
              </div>
              <button
                onClick={() => copyLink(s.share_token, s.id)}
                style={{
                  padding: '4px 9px', borderRadius: 5, fontSize: 11.5,
                  border: '1px solid var(--line)', background: 'var(--paper)',
                  color: copiedId === s.id ? 'oklch(0.45 0.12 160)' : 'var(--ink-2)',
                  cursor: 'pointer', fontFamily: 'var(--sans)',
                }}
              >
                {copiedId === s.id ? '已复制' : '复制链接'}
              </button>
              <button
                onClick={() => void revokeShare(s.id)}
                title="撤销分享"
                style={{
                  padding: '4px 7px', borderRadius: 5, fontSize: 11,
                  border: '1px solid var(--line)', background: 'var(--paper)',
                  color: 'var(--ink-3)', cursor: 'pointer',
                }}
              >
                撤销
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function StartAnalysisBanner({
  runState,
  triggering,
  onStart,
}: {
  runState: string | null;
  triggering: boolean;
  onStart: () => void;
}) {
  const inProgress = runState === 'running' || runState === 'queued';
  const label =
    runState === 'running'   ? '分析进行中，请稍候…'
    : runState === 'queued'  ? '分析已排队，等待执行…'
    : runState === 'failed'  ? '上次分析失败，可重新生成'
    : runState === 'cancelled' ? '上次分析已取消，可重新生成'
    : '此素材尚未完成分析';

  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      padding: '7px 28px',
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
            animation: 'pulse 1.4s ease-in-out infinite',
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

export default MeetingDetailShell;
