// PortalHome — 登录后中枢导航大堂（Atelier / Architectural Atlas）
// 定位：独立于旧 Layout 的全屏入口中枢，连接 会议洞察 / CEO 棱镜 / 内容知识库 / 专家与流水线。
// 视觉语言：石膏石灰岩 × 深松墨绿 × 铜绿 × 拉丝暖铜（区别于 Meeting 的暖纸陶土与 CEO 的深夜月金）。

import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useTasks } from '../../contexts/TasksContext';
import { WorkspacePill } from '../../components/WorkspacePill';
import { meetingNotesApi } from '../../api/meetingNotes';
import { fetchCeoDirty } from '../../api/ceoDirty';
import { PortalArtwork } from './PortalArtwork';
import { PortalCommandPalette } from './PortalCommandPalette';
import './portal.css';

type PortalStyleId = 'limestone' | 'obsidian' | 'editorial';

const PORTAL_STYLES: ReadonlyArray<{
  id: PortalStyleId;
  label: string;
  tagline: string;
  dot: string;
  meetingTone: string;
  libraryTone: string;
  studioTone: string;
  ceoTone: string;
}> = [
  {
    id: 'limestone',
    label: '石膏松墨',
    tagline: 'ARCHITECTURAL LIMESTONE · 日光美术馆大厅',
    dot: '#23685C',
    meetingTone: '#BD5337',
    libraryTone: '#23685C',
    studioTone: '#8F6237',
    ceoTone: '#D9B88E',
  },
  {
    id: 'obsidian',
    label: '黑曜黄铜',
    tagline: 'OBSIDIAN OBSERVATORY · 精密极夜中控台',
    dot: '#D4AE7A',
    meetingTone: '#E07A5F',
    libraryTone: '#54B4A2',
    studioTone: '#D4AE7A',
    ceoTone: '#D9B88E',
  },
  {
    id: 'editorial',
    label: '墨蓝印局',
    tagline: 'COBALT & IVORY PRESS · 瑞士印刷季刊',
    dot: '#162B5C',
    meetingTone: '#C83E2B',
    libraryTone: '#162B5C',
    studioTone: '#162B5C',
    ceoTone: '#F4C983',
  },
];

const STYLE_STORAGE_KEY = 'atelier_portal_style';

function resolveInitialStyle(param: string | null): PortalStyleId {
  if (param === 'limestone' || param === 'obsidian' || param === 'editorial') return param;
  try {
    const saved = localStorage.getItem(STYLE_STORAGE_KEY);
    if (saved === 'limestone' || saved === 'obsidian' || saved === 'editorial') return saved;
  } catch { /* ignore */ }
  return 'limestone';
}

interface RecentMeeting {
  id: string;
  title: string;
  date?: string;
}

interface LivePulse {
  meetingsTotal: number | null;
  recentMeetings: RecentMeeting[];
  factsTotal: number | null;
  entitiesTotal: number | null;
  ceoDirtyCount: number | null;
  openCommitments: number | null;
}

const PRISM_DOTS = [
  { label: '方向', color: '#D9B88E' },
  { label: '董事会', color: '#C87F72' },
  { label: '协调', color: '#78A89A' },
  { label: '团队', color: '#D69A5B' },
  { label: '各方', color: '#8A9CC6' },
  { label: '个人', color: '#B08EC2' },
];

const COGNITIVE_FLOW = [
  {
    num: 'STEP 01',
    title: '捕捉一线信号',
    sub: '上传会议录音或导入研报素材，拆解人物、决策与隐含假设',
    to: '/meeting/new',
  },
  {
    num: 'STEP 02',
    title: '沉淀永久记忆',
    sub: '结构化事实与实体图谱入库，物化为可追溯的 Wiki 档案',
    to: '/content-library/wiki',
  },
  {
    num: 'STEP 03',
    title: '专家推演与生产',
    sub: '调用专家顾问团与蓝军三轮交叉评审，产出高密度研报',
    to: '/expert-chat',
  },
  {
    num: 'STEP 04',
    title: '六棱镜战略复盘',
    sub: '在全景画板与六间决策室里审视承诺、风险与方向偏移',
    to: '/ceo/internal/ceo/panorama',
  },
];

const DIRECTORY_GROUPS = [
  {
    title: '复核与数据治理 · Governance',
    links: [
      { label: '关系复核', to: '/meeting/review/relations' },
      { label: '实体合并', to: '/meeting/review/merges' },
      { label: '待认领人名', to: '/meeting/review/unresolved' },
      { label: '人物花名册', to: '/meeting/people-roster' },
      { label: '生成中心', to: '/meeting/generation-center' },
      { label: '纵向视图', to: '/meeting/longitudinal' },
    ],
  },
  {
    title: '深度研究与洞察 · Research',
    links: [
      { label: '热点洞察', to: '/hot-topics' },
      { label: '研报素材', to: '/assets/reports' },
      { label: 'RSS 订阅源', to: '/assets/rss' },
      { label: '争议话题', to: '/content-library/contradictions' },
      { label: '观点演化', to: '/content-library/beliefs' },
      { label: '质量看板', to: '/quality-dashboard' },
    ],
  },
  {
    title: '工作区与系统 · System',
    links: [
      { label: '工作区管理', to: '/settings/workspaces' },
      { label: '分类体系', to: '/admin/taxonomy' },
      { label: 'Copilot 助手', to: '/copilot' },
      { label: '合规审查', to: '/compliance' },
      { label: '系统设置', to: '/settings' },
      { label: '流水线旧看板', to: '/dashboard' },
    ],
  },
];

function getTimeContext() {
  const now = new Date();
  const hour = now.getHours();
  const greeting =
    hour < 6 ? '夜深了' :
    hour < 12 ? '早安' :
    hour < 14 ? '午安' :
    hour < 18 ? '下午好' :
    '晚上好';

  const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const dateStamp = `${yyyy} · ${mm} · ${dd} · ${weekdays[now.getDay()]}`;
  return { greeting, dateStamp };
}

function fmtCount(v: number | null): string {
  if (v === null) return '—';
  if (v >= 10000) return `${(v / 1000).toFixed(1)}k`;
  return String(v);
}

export function PortalHome() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, currentWorkspace, logout } = useAuth();
  const { tasks } = useTasks();

  const [styleId, setStyleId] = useState<PortalStyleId>(() => resolveInitialStyle(searchParams.get('style')));
  const activeStyle = useMemo(
    () => PORTAL_STYLES.find((s) => s.id === styleId) ?? PORTAL_STYLES[0],
    [styleId],
  );

  const selectStyle = (next: PortalStyleId) => {
    setStyleId(next);
    try { localStorage.setItem(STYLE_STORAGE_KEY, next); } catch { /* ignore */ }
    if (searchParams.has('style')) {
      const p = new URLSearchParams(searchParams);
      p.set('style', next);
      setSearchParams(p, { replace: true });
    }
  };

  const [cmdOpen, setCmdOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);

  const [pulse, setPulse] = useState<LivePulse>({
    meetingsTotal: null,
    recentMeetings: [],
    factsTotal: null,
    entitiesTotal: null,
    ceoDirtyCount: null,
    openCommitments: null,
  });

  const { greeting, dateStamp } = useMemo(() => getTimeContext(), []);

  // 拉取轻量实时脉搏（静默容错，任何端点不可用都不阻断页面）
  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([
      meetingNotesApi.listMeetings({ limit: 5 }),
      meetingNotesApi.getTodayStats(),
      fetchCeoDirty(),
      fetch('/api/v1/content-library/facts?limit=1').then((r) => (r.ok ? r.json() : null)),
      fetch('/api/v1/content-library/entities?limit=1').then((r) => (r.ok ? r.json() : null)),
    ]).then(([rMeetings, rStats, rDirty, rFacts, rEntities]) => {
      if (cancelled) return;

      const meetingPayload = rMeetings.status === 'fulfilled' ? (rMeetings.value as any) : null;
      const items: RecentMeeting[] = Array.isArray(meetingPayload?.items)
        ? meetingPayload.items.map((m: any) => ({
            id: String(m.id),
            title: String(m.title || '未命名会议'),
            date: m.date ? String(m.date).slice(0, 10) : undefined,
          }))
        : [];
      const meetingsTotal =
        typeof meetingPayload?.total === 'number'
          ? meetingPayload.total
          : items.length > 0
            ? items.length
            : null;

      const statsPayload = rStats.status === 'fulfilled' ? (rStats.value as any) : null;
      const openCommitments =
        typeof statsPayload?.commitments?.total === 'number' ? statsPayload.commitments.total : null;

      const ceoDirtyCount = rDirty.status === 'fulfilled' ? rDirty.value.length : null;

      const extractTotal = (v: any): number | null => {
        if (!v) return null;
        if (typeof v.total === 'number') return v.total;
        if (typeof v.totalCount === 'number') return v.totalCount;
        if (Array.isArray(v)) return v.length;
        return null;
      };

      setPulse({
        meetingsTotal,
        recentMeetings: items,
        factsTotal: rFacts.status === 'fulfilled' ? extractTotal(rFacts.value) : null,
        entitiesTotal: rEntities.status === 'fulfilled' ? extractTotal(rEntities.value) : null,
        ceoDirtyCount,
        openCommitments,
      });
    });

    return () => {
      cancelled = true;
    };
  }, [currentWorkspace?.id]);

  // 键盘快捷键：⌘K 打开直达面板；1/2/3/4 速跳四大核心应用
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
        return;
      }
      if (cmdOpen || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === '1') navigate('/meeting/today');
      else if (e.key === '2') navigate('/ceo/internal/ceo');
      else if (e.key === '3') navigate('/content-library');
      else if (e.key === '4') navigate('/expert-library');
      else if (e.key.toLowerCase() === 't') {
        const idx = PORTAL_STYLES.findIndex((s) => s.id === styleId);
        const next = PORTAL_STYLES[(idx + 1) % PORTAL_STYLES.length].id;
        selectStyle(next);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cmdOpen, navigate, styleId]);

  // 点外部关闭用户菜单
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
    () => tasks.filter((t) => !['completed', 'failed', 'cancelled'].includes(t.status)).length,
    [tasks],
  );

  const latestMeeting = pulse.recentMeetings[0] ?? null;
  const displayName = user?.name?.trim() || user?.email?.split('@')[0] || '';

  return (
    <div className="portal-atlas" data-style={styleId}>
      <div className="portal-atlas-backdrop" />
      <div className="portal-atlas-grid" />

      <PortalCommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        recentMeetings={pulse.recentMeetings}
      />

      {/* 顶部极简建筑带 */}
      <header className="portal-topbar">
        <div className="portal-topbar-inner">
          <div className="portal-brand">
            <div className="portal-crest">A</div>
            <div style={{ minWidth: 0 }}>
              <div className="portal-brand-title">Atelier</div>
              <div className="portal-brand-sub">Cognitive Atlas · 中枢大厅</div>
            </div>
            <div style={{ marginLeft: 8 }}>
              <WorkspacePill tone={styleId === 'obsidian' ? 'dark' : 'light'} size="xs" />
            </div>
          </div>

          {/* 3 套中枢视觉风格实时切换 */}
          <div className="portal-style-switcher" role="group" aria-label="切换中枢大厅视觉风格" title="切换视觉风格（快捷键 T）">
            {PORTAL_STYLES.map((s) => (
              <button
                key={s.id}
                type="button"
                className="portal-style-btn"
                data-active={styleId === s.id}
                onClick={() => selectStyle(s.id)}
              >
                <span className="portal-style-dot" style={{ background: styleId === s.id ? 'currentColor' : s.dot }} />
                <span className="portal-style-text">{s.label}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            className="portal-search-trigger"
            onClick={() => setCmdOpen(true)}
            title="打开快捷直达 (⌘K)"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-3.5-3.5" strokeLinecap="round" />
            </svg>
            <span className="portal-search-label">直达模块、房间或会议…</span>
            <span className="portal-kbd">⌘K</span>
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexShrink: 0 }}>
            <span
              className="portal-topbar-date"
              style={{
                fontFamily: 'var(--p-mono)',
                fontSize: 10.5,
                letterSpacing: '0.1em',
                color: 'var(--p-ink-3)',
              }}
            >
              {dateStamp}
            </span>

            <div ref={userMenuRef} style={{ position: 'relative' }}>
              <button
                type="button"
                onClick={() => setUserMenuOpen((v) => !v)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '4px 10px 4px 5px',
                  borderRadius: 99,
                  border: '1px solid var(--p-line)',
                  background: 'var(--p-surface)',
                  cursor: 'pointer',
                  color: 'var(--p-ink)',
                  fontSize: 12.5,
                  fontFamily: 'var(--p-sans)',
                }}
              >
                <span
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 99,
                    background: 'var(--p-pine)',
                    color: '#F4EFE6',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontFamily: 'var(--p-serif)',
                    fontSize: 12,
                    fontStyle: 'italic',
                  }}
                >
                  {(displayName[0] || 'U').toUpperCase()}
                </span>
                <span style={{ maxWidth: 96, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {displayName || '账户'}
                </span>
              </button>

              {userMenuOpen && (
                <div
                  style={{
                    position: 'absolute',
                    right: 0,
                    top: 'calc(100% + 8px)',
                    width: 210,
                    background: 'var(--p-surface)',
                    border: '1px solid var(--p-line)',
                    borderRadius: 10,
                    boxShadow: '0 20px 48px -18px rgba(19, 42, 37, 0.28)',
                    padding: 6,
                    zIndex: 60,
                  }}
                >
                  {user?.email && (
                    <div
                      style={{
                        padding: '8px 10px',
                        borderBottom: '1px solid var(--p-line-2)',
                        marginBottom: 4,
                      }}
                    >
                      <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--p-ink)' }}>{displayName}</div>
                      <div style={{ fontFamily: 'var(--p-mono)', fontSize: 10, color: 'var(--p-ink-4)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis' }}>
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
                      onClick={() => {
                        setUserMenuOpen(false);
                        navigate(it.to);
                      }}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        padding: '8px 10px',
                        border: 0,
                        borderRadius: 6,
                        background: 'transparent',
                        cursor: 'pointer',
                        fontSize: 12.5,
                        color: 'var(--p-ink-2)',
                      }}
                      onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--p-pine-soft)'; }}
                      onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                    >
                      {it.label}
                    </button>
                  ))}
                  <div style={{ height: 1, background: 'var(--p-line-2)', margin: '4px 0' }} />
                  <button
                    type="button"
                    onClick={async () => {
                      setUserMenuOpen(false);
                      await logout();
                      navigate('/login', { replace: true });
                    }}
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      padding: '8px 10px',
                      border: 0,
                      borderRadius: 6,
                      background: 'transparent',
                      cursor: 'pointer',
                      fontSize: 12.5,
                      color: '#B53D30',
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(181, 61, 48, 0.08)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                  >
                    退出登录
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* 主画廊 */}
      <main className="portal-container">
        {/* Masthead：左刊头问候 + 右实时脉搏仪 */}
        <section className="portal-masthead portal-reveal">
          <div>
            <div className="portal-eyebrow">
              <span className="portal-eyebrow-dot" />
              <span>§00 · WORKSPACE ATLAS</span>
              {currentWorkspace?.name && (
                <span style={{ color: 'var(--p-ink-4)' }}>· {currentWorkspace.name}</span>
              )}
            </div>
            <h1 className="portal-title">
              {greeting}{displayName ? `，${displayName}` : ''}。
              <br />
              今天从哪一重<em>认知空间</em>开始？
            </h1>
            <p className="portal-subtitle">
              从一线会议的原始信号，到永久沉淀的内容图谱，再到专家顾问团推演与 CEO 六棱镜复盘——四座相连的场馆，构成你的组织外脑。
            </p>
          </div>

          <div className="portal-telemetry portal-reveal portal-reveal-d1">
            <div className="portal-telemetry-head">
              <span>LIVE TELEMETRY · 实时脉搏</span>
              <span style={{ color: 'var(--p-verdigris)' }}>● ONLINE</span>
            </div>
            <div className="portal-telemetry-grid">
              <button type="button" className="portal-metric" onClick={() => navigate('/meeting/library')}>
                <span className="portal-metric-val">{fmtCount(pulse.meetingsTotal)}</span>
                <span className="portal-metric-label">
                  <span style={{ color: 'var(--p-meeting)' }}>●</span> 会议档案
                </span>
              </button>

              <button type="button" className="portal-metric" onClick={() => navigate('/content-library/facts')}>
                <span className="portal-metric-val">{fmtCount(pulse.factsTotal)}</span>
                <span className="portal-metric-label">
                  <span style={{ color: 'var(--p-verdigris)' }}>●</span> 沉淀事实
                </span>
              </button>

              <button type="button" className="portal-metric" onClick={() => navigate('/tasks')}>
                <span className="portal-metric-val">{activeTasksCount}</span>
                <span className="portal-metric-label">
                  <span style={{ color: 'var(--p-studio)' }}>●</span> 进行中任务
                </span>
              </button>

              <button type="button" className="portal-metric" onClick={() => navigate('/ceo/internal/ceo')}>
                <span className="portal-metric-val">
                  {pulse.ceoDirtyCount !== null ? pulse.ceoDirtyCount : '6'}
                </span>
                <span className="portal-metric-label">
                  <span style={{ color: 'var(--p-brass)' }}>●</span>{' '}
                  {pulse.ceoDirtyCount !== null ? '棱镜待刷新' : '棱镜房间'}
                </span>
              </button>
            </div>
          </div>
        </section>

        {/* §01 四大核心应用展馆 */}
        <section className="portal-reveal portal-reveal-d2">
          <div className="portal-section-head">
            <div className="portal-section-tag">
              <strong>§01</strong> 核心世界 · PRIMARY PAVILIONS
            </div>
              <div className="portal-section-hint">按 1–4 速跳 · T 切换风格 · ⌘K 全局检索</div>
            </div>

          <div className="portal-pavilions">
            {/* 01 会议洞察 — Span 7 */}
            <article
              className="portal-card portal-card-span-7"
              role="button"
              tabIndex={0}
              onClick={() => navigate('/meeting/today')}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && navigate('/meeting/today')}
            >
              <div className="portal-card-rule" style={{ background: `linear-gradient(90deg, ${activeStyle.meetingTone}, transparent)` }} />
              <PortalArtwork kind="meeting" color={activeStyle.meetingTone} />

              <div>
                <div className="portal-card-top">
                  <div className="portal-card-index" style={{ color: activeStyle.meetingTone }}>
                    <span>01 / MINUTES</span>
                    <span style={{ color: 'var(--p-ink-4)' }}>· 外部信号捕捉</span>
                  </div>
                  <span className="portal-keycap" title="按 1 进入">1</span>
                </div>

                <div className="portal-card-body">
                  <h2 className="portal-card-title">会议洞察</h2>
                  <p className="portal-card-desc">
                    把冗长的语音与逐字稿，炼成人物、项目、知识三轴结构，持续追踪承诺兑现、决策演进与假设证伪。
                  </p>

                  {latestMeeting ? (
                    <div
                      className="portal-card-signal"
                      onClick={(e) => {
                        e.stopPropagation();
                        navigate(`/meeting/${latestMeeting.id}/a`);
                      }}
                    >
                      <span style={{ width: 6, height: 6, borderRadius: 99, background: '#BD5337', flexShrink: 0 }} />
                      <span style={{ fontFamily: 'var(--p-mono)', fontSize: 10, color: 'var(--p-ink-3)', flexShrink: 0 }}>
                        最新解析
                      </span>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 }}>
                        {latestMeeting.title}
                      </span>
                      {pulse.openCommitments !== null && pulse.openCommitments > 0 && (
                        <span style={{ marginLeft: 'auto', fontFamily: 'var(--p-mono)', fontSize: 10.5, color: '#BD5337', flexShrink: 0 }}>
                          {pulse.openCommitments} 待跟进
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="portal-card-signal">
                      <span style={{ width: 6, height: 6, borderRadius: 99, background: '#BD5337', flexShrink: 0 }} />
                      <span>暖纸编辑部 · 支持分阶段 Staged 解析与三轴纵向追踪</span>
                    </div>
                  )}
                </div>
              </div>

              <div className="portal-card-footer">
                <div className="portal-chips">
                  {[
                    { label: '今天', to: '/meeting/today' },
                    { label: '会议库', to: '/meeting/library' },
                    { label: '项目轴', to: '/meeting/axes/projects' },
                    { label: '+ 新建纪要', to: '/meeting/new' },
                  ].map((c) => (
                    <button
                      key={c.to}
                      type="button"
                      className="portal-chip"
                      onClick={(e) => {
                        e.stopPropagation();
                        navigate(c.to);
                      }}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
                <span className="portal-card-enter" style={{ color: activeStyle.meetingTone }}>
                  进入 <span className="portal-card-arrow">→</span>
                </span>
              </div>
            </article>

            {/* 02 CEO 棱镜 — Span 5（日光大厅中的暗夜之门） */}
            <article
              className="portal-card portal-card-span-5 portal-card-nocturne"
              role="button"
              tabIndex={0}
              onClick={() => navigate('/ceo/internal/ceo')}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && navigate('/ceo/internal/ceo')}
            >
              <div className="portal-card-rule" style={{ background: `linear-gradient(90deg, ${activeStyle.ceoTone}, transparent)` }} />
              <PortalArtwork kind="ceo" color={activeStyle.ceoTone} />

              <div>
                <div className="portal-card-top">
                  <div className="portal-card-index" style={{ color: activeStyle.ceoTone }}>
                    <span>02 / NOCTURNE</span>
                    <span style={{ color: 'rgba(232,227,216,0.45)' }}>· 内部世界</span>
                  </div>
                  <span className="portal-keycap" title="按 2 进入">2</span>
                </div>

                <div className="portal-card-body">
                  <h2 className="portal-card-title">CEO 六棱镜</h2>
                  <p className="portal-card-desc">
                    六个静谧的决策房间与全景画板——在罗盘、董事会、塔台、作战室、局势与阳台中审视全局。
                  </p>

                  <div className="portal-card-signal" style={{ flexWrap: 'wrap', gap: 10 }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      {PRISM_DOTS.map((d) => (
                        <span
                          key={d.label}
                          title={d.label}
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: 99,
                            background: d.color,
                            boxShadow: `0 0 8px ${d.color}88`,
                          }}
                        />
                      ))}
                    </div>
                    <span style={{ fontFamily: 'var(--p-mono)', fontSize: 10.5, color: '#D9B88E' }}>
                      {pulse.ceoDirtyCount && pulse.ceoDirtyCount > 0
                        ? `${pulse.ceoDirtyCount} 项视图有新信号待刷新`
                        : '六间棱镜均已同步'}
                    </span>
                  </div>
                </div>
              </div>

              <div className="portal-card-footer">
                <div className="portal-chips">
                  {[
                    { label: '六棱镜', to: '/ceo/internal/ceo' },
                    { label: '全景画板', to: '/ceo/internal/ceo/panorama' },
                    { label: '罗盘', to: '/ceo/internal/ceo/compass' },
                    { label: '作战室', to: '/ceo/internal/ceo/war-room' },
                  ].map((c) => (
                    <button
                      key={c.to}
                      type="button"
                      className="portal-chip"
                      onClick={(e) => {
                        e.stopPropagation();
                        navigate(c.to);
                      }}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
                <span className="portal-card-enter" style={{ color: '#D9B88E' }}>
                  步入 <span className="portal-card-arrow">→</span>
                </span>
              </div>
            </article>

            {/* 03 内容知识库 — Span 5 */}
            <article
              className="portal-card portal-card-span-5"
              role="button"
              tabIndex={0}
              onClick={() => navigate('/content-library')}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && navigate('/content-library')}
            >
              <div className="portal-card-rule" style={{ background: `linear-gradient(90deg, ${activeStyle.libraryTone}, transparent)` }} />
              <PortalArtwork kind="library" color={activeStyle.libraryTone} />

              <div>
                <div className="portal-card-top">
                  <div className="portal-card-index" style={{ color: activeStyle.libraryTone }}>
                    <span>03 / ATLAS</span>
                    <span style={{ color: 'var(--p-ink-4)' }}>· 永久记忆层</span>
                  </div>
                  <span className="portal-keycap" title="按 3 进入">3</span>
                </div>

                <div className="portal-card-body">
                  <h2 className="portal-card-title">内容知识库</h2>
                  <p className="portal-card-desc">
                    十五类结构化知识产出：事实三元组、实体图谱、知识空白、专家共识与 Obsidian 风格 Wiki 物化。
                  </p>

                  <div className="portal-card-signal">
                    <span style={{ width: 6, height: 6, borderRadius: 99, background: '#23685C', flexShrink: 0 }} />
                    <span style={{ fontFamily: 'var(--p-mono)', fontSize: 11 }}>
                      {pulse.factsTotal !== null || pulse.entitiesTotal !== null
                        ? `${fmtCount(pulse.factsTotal)} 事实 · ${fmtCount(pulse.entitiesTotal)} 实体`
                        : '事实 · 实体 · 观点演化 · Wiki'}
                    </span>
                  </div>
                </div>
              </div>

              <div className="portal-card-footer">
                <div className="portal-chips">
                  {[
                    { label: '产出物总览', to: '/content-library' },
                    { label: 'Wiki 物化', to: '/content-library/wiki' },
                    { label: '事实浏览', to: '/content-library/facts' },
                    { label: '实体图谱', to: '/content-library/entities' },
                  ].map((c) => (
                    <button
                      key={c.to}
                      type="button"
                      className="portal-chip"
                      onClick={(e) => {
                        e.stopPropagation();
                        navigate(c.to);
                      }}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
                <span className="portal-card-enter" style={{ color: activeStyle.libraryTone }}>
                  查阅 <span className="portal-card-arrow">→</span>
                </span>
              </div>
            </article>

            {/* 04 专家顾问与内容流水线 — Span 7 */}
            <article
              className="portal-card portal-card-span-7"
              role="button"
              tabIndex={0}
              onClick={() => navigate('/expert-library')}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && navigate('/expert-library')}
            >
              <div className="portal-card-rule" style={{ background: `linear-gradient(90deg, ${activeStyle.studioTone}, var(--p-studio))` }} />
              <PortalArtwork kind="studio" color={activeStyle.studioTone} />

              <div>
                <div className="portal-card-top">
                  <div className="portal-card-index" style={{ color: activeStyle.studioTone }}>
                    <span>04 / COUNCIL &amp; STUDIO</span>
                    <span style={{ color: 'var(--p-ink-4)' }}>· 专家推演与生产</span>
                  </div>
                  <span className="portal-keycap" title="按 4 进入">4</span>
                </div>

                <div className="portal-card-body">
                  <h2 className="portal-card-title">专家顾问团 · 生产流水线</h2>
                  <p className="portal-card-desc">
                    调动领域专家库、心智模型与多轮蓝军辩论，驱动选题、深度研究、写作评审到终稿交付的完整流水线。
                  </p>

                  <div className="portal-card-signal">
                    <span style={{ width: 6, height: 6, borderRadius: 99, background: '#A67546', flexShrink: 0 }} />
                    <span style={{ fontFamily: 'var(--p-mono)', fontSize: 11 }}>
                      {tasks.length > 0
                        ? `共 ${tasks.length} 个生产任务 · ${activeTasksCount} 进行中`
                        : '专家库 · 对话与辩论 · 3×3×2 蓝军评审'}
                    </span>
                  </div>
                </div>
              </div>

              <div className="portal-card-footer">
                <div className="portal-chips">
                  {[
                    { label: '专家库', to: '/expert-library' },
                    { label: '专家对话', to: '/expert-chat' },
                    { label: '专家辩论', to: '/expert-debate' },
                    { label: '任务中心', to: '/tasks' },
                    { label: '素材研报', to: '/assets' },
                    { label: '仪表盘', to: '/dashboard' },
                  ].map((c) => (
                    <button
                      key={c.to}
                      type="button"
                      className="portal-chip"
                      onClick={(e) => {
                        e.stopPropagation();
                        navigate(c.to);
                      }}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
                <span className="portal-card-enter" style={{ color: activeStyle.studioTone }}>
                  启程 <span className="portal-card-arrow">→</span>
                </span>
              </div>
            </article>
          </div>
        </section>

        {/* §02 认知闭环链路 */}
        <section className="portal-reveal portal-reveal-d3" style={{ marginBottom: 34 }}>
          <div className="portal-section-head">
            <div className="portal-section-tag">
              <strong>§02</strong> 认知闭环 · COGNITIVE WORKFLOW
            </div>
            <div className="portal-section-hint">点击任意环节直接切入</div>
          </div>

          <div className="portal-flow">
            {COGNITIVE_FLOW.map((step) => (
              <button
                key={step.num}
                type="button"
                className="portal-flow-step"
                onClick={() => navigate(step.to)}
              >
                <span className="portal-flow-num">{step.num}</span>
                <span className="portal-flow-title">{step.title}</span>
                <span className="portal-flow-sub">{step.sub}</span>
              </button>
            ))}
          </div>
        </section>

        {/* §03 博物馆楼层索引式全域目录 */}
        <section className="portal-reveal portal-reveal-d4">
          <div className="portal-section-head">
            <div className="portal-section-tag">
              <strong>§03</strong> 全域索引 · FLOOR DIRECTORY
            </div>
            <div className="portal-section-hint">次级治理、研究与系统工具</div>
          </div>

          <div className="portal-directory">
            {DIRECTORY_GROUPS.map((group) => (
              <div key={group.title}>
                <div className="portal-dir-col-title">{group.title}</div>
                <div className="portal-dir-links">
                  {group.links.map((lk) => (
                    <button
                      key={lk.to}
                      type="button"
                      className="portal-dir-link"
                      onClick={() => navigate(lk.to)}
                    >
                      {lk.label}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}

export default PortalHome;
