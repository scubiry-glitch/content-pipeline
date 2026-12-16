import React, { lazy, useEffect, useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceScreen } from '../src/shared/WorkspaceScreen';
import { MeetingShell } from '../src/apps/meeting/MeetingShell';
import { KnowledgeShell } from '../src/apps/knowledge/KnowledgeShell';
import { MeetingDetailShell } from '../src/prototype/meeting/MeetingDetailShell';
import { MeetingToday } from '../src/apps/meeting/today/MeetingToday';
import { ViewCacheProvider, createViewCacheStore } from '../src/shared/viewCache';

const authState = vi.hoisted(() => ({
  currentWorkspace: { id: 'ws-a', name: '工作区甲', slug: 'ws-a', role: 'owner' as const } as {
    id: string;
    name: string;
    slug: string;
    role: 'owner' | 'admin' | 'member';
  } | null,
}));

const mnMocks = vi.hoisted(() => ({
  getMeetingHealth: vi.fn(),
  getMeetingDetail: vi.fn(),
  getTodayStats: vi.fn(),
  getRecentMeetings: vi.fn(),
}));

vi.mock('../src/contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'u1', email: 'u1@test.local', name: '测试人', isSuperAdmin: false, mustChangePassword: false },
    currentWorkspace: authState.currentWorkspace,
    workspaces: [],
    loading: false,
    via: 'session',
    sessionExpiresAt: null,
    login: async () => {},
    logout: async () => {},
    switchWorkspace: async () => {},
    refresh: async () => {},
  }),
  useOptionalAuth: () => ({
    currentWorkspace: authState.currentWorkspace,
  }),
}));

vi.mock('../src/components/WorkspacePill', () => ({ WorkspacePill: () => null }));
vi.mock('../src/apps/meeting/ask/MeetingAskProvider', () => ({
  MeetingAskProvider: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock('../src/api/meetingNotes', () => ({
  meetingNotesApi: mnMocks,
}));

let root: ReactTestRenderer | undefined;

function stubBrowserEnv() {
  const store: Record<string, string> = {};
  const mq = {
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  vi.stubGlobal('window', {
    matchMedia: vi.fn(() => mq),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => { store[k] = String(v); },
    removeItem: (k: string) => { delete store[k]; },
    clear: () => { for (const k of Object.keys(store)) delete store[k]; },
  });
}

function visibleText(node: ReactTestRenderer): string {
  return node.root
    .findAll((n) => typeof n.type === 'string')
    .flatMap((n) => n.children.filter((c) => typeof c === 'string'))
    .join(' ');
}

beforeEach(() => {
  authState.currentWorkspace = { id: 'ws-a', name: '工作区甲', slug: 'ws-a', role: 'owner' };
  mnMocks.getMeetingHealth.mockReset().mockResolvedValue(null);
  mnMocks.getMeetingDetail.mockReset();
  mnMocks.getTodayStats.mockReset();
  mnMocks.getRecentMeetings.mockReset();
});

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
    root = undefined;
  }
  vi.unstubAllGlobals();
});

describe('壳层常驻与局部加载体验', () => {
  it('WorkspaceScreen 在同工作区切换 :id 时保留壳层，仅 resetOnId 或切工作区时重置', async () => {
    let mounts = 0;
    let go!: (to: string) => void;
    function ProbeShell() {
      const navigate = useNavigate();
      go = navigate;
      useEffect(() => {
        mounts += 1;
      }, []);
      return <div data-testid="probe-shell" />;
    }

    const app = (resetOnId: boolean) => (
      <MemoryRouter initialEntries={['/item/one']}>
        <Routes>
          <Route path="/item/:id" element={<WorkspaceScreen resetOnId={resetOnId}><ProbeShell /></WorkspaceScreen>} />
        </Routes>
      </MemoryRouter>
    );

    await act(async () => {
      root = create(app(false));
    });
    expect(mounts).toBe(1);

    await act(async () => go('/item/two'));
    expect(mounts).toBe(1);

    authState.currentWorkspace = { id: 'ws-b', name: '工作区乙', slug: 'ws-b', role: 'owner' };
    await act(async () => {
      root!.update(app(false));
    });
    expect(mounts).toBe(2);

    act(() => root!.unmount());
    mounts = 0;
    await act(async () => {
      root = create(app(true));
    });
    expect(mounts).toBe(1);
    await act(async () => go('/item/three'));
    expect(mounts).toBe(2);
  });

  it('MeetingShell 与 KnowledgeShell 在子路由挂起时保留侧栏与顶栏，仅主内容区展示骨架', async () => {
    stubBrowserEnv();
    const PendingPage = lazy(() => new Promise<{ default: React.ComponentType }>(() => {}));

    await act(async () => {
      root = create(
        <MemoryRouter initialEntries={['/meeting/today']}>
          <Routes>
            <Route path="/meeting" element={<MeetingShell />}>
              <Route path="today" element={<PendingPage />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
    });
    expect(root!.root.findAllByType('aside')).toHaveLength(1);
    expect(root!.root.findAllByProps({ 'aria-label': '会议导航' }).length).toBeGreaterThanOrEqual(1);
    expect(root!.root.findAllByProps({ role: 'status', 'aria-busy': 'true' })).toHaveLength(1);
    expect(visibleText(root!)).toContain('正在加载页面…');

    act(() => root!.unmount());

    await act(async () => {
      root = create(
        <MemoryRouter initialEntries={['/kb/storylines']}>
          <Routes>
            <Route path="/kb" element={<KnowledgeShell />}>
              <Route path="storylines" element={<PendingPage />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
    });
    expect(root!.root.findAllByType('aside')).toHaveLength(1);
    expect(root!.root.findAllByType('header')).toHaveLength(1);
    expect(root!.root.findAllByProps({ role: 'status', 'aria-busy': 'true' })).toHaveLength(1);
    expect(visibleText(root!)).toContain('正在加载页面…');
  });

  it('MeetingDetailShell 在接口未就绪与子视图切换挂起时始终保留顶部操作栏与读析核导航', async () => {
    stubBrowserEnv();
    const meetingId = '19122830-64cb-488a-842f-8e158683faf1';
    let resolveDetail!: (v: unknown) => void;
    mnMocks.getMeetingDetail.mockReturnValue(new Promise((r) => { resolveDetail = r; }));

    const PendingTabB = lazy(() => new Promise<{ default: React.ComponentType }>(() => {}));
    let headerMounts = 0;
    function TabA() {
      useEffect(() => { headerMounts += 1; }, []);
      return <div>视图 A 内容</div>;
    }

    await act(async () => {
      root = create(
        <MemoryRouter initialEntries={[`/meeting/${meetingId}/a`]}>
          <Routes>
            <Route path="/meeting/:id" element={<MeetingDetailShell />}>
              <Route path="a" element={<TabA />} />
              <Route path="b" element={<PendingTabB />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
    });

    // 加载中时顶栏与读/析/核导航立即可见，内容区呈现骨架
    const backBtn = root!.root.findAllByType('button').find((b) => b.props['aria-label'] === '返回会议库');
    expect(backBtn).toBeTruthy();
    const tabsNav = root!.root.findByProps({ 'aria-label': '纪要视图' });
    expect(tabsNav.findAllByType('a').map((a) => a.props['aria-label'])).toEqual([
      '读 · 议题与纪要',
      '析 · 分歧与人物',
      '核 · 复核与原文',
    ]);
    expect(root!.root.findAllByProps({ role: 'status', 'aria-busy': 'true' }).length).toBeGreaterThanOrEqual(1);
    expect(visibleText(root!)).toContain('正在读取会议…');

    await act(async () => {
      resolveDetail({ analysis: { meetingId, title: '季度战略复盘会', sections: [] } });
    });
    expect(visibleText(root!)).toContain('季度战略复盘会');
    expect(visibleText(root!)).toContain('视图 A 内容');
    expect(headerMounts).toBe(1);

    // 切换到挂起的懒加载子视图时，顶栏仍保持可见，仅 Outlet 内部显示切换骨架
    const tabBLink = root!.root
      .findByProps({ 'aria-label': '纪要视图' })
      .findAllByType('a')
      .find((a) => a.props['aria-label'] === '析 · 分歧与人物')!;
    await act(async () => {
      tabBLink.props.onClick({ button: 0, preventDefault() {} });
    });
    expect(visibleText(root!)).toContain('季度战略复盘会');
    expect(visibleText(root!)).toContain('正在切换纪要视图…');
  });

  it('ViewCacheProvider 支持同工作区二次访问秒出与后台刷新，切换工作区彻底隔离并支持按前缀失效', async () => {
    const firstStats = {
      commitments: { total: 2, overdue: 0, dueThisWeek: 1 },
      openQuestions: { total: 1, longUnresolved: 0 },
      newJudgments: { total: 1 },
      previews: {
        due: [{ id: 'c1', text: '旧缓存承诺', owner: '张三', meetingId: 'm1', date: '2026-12-15T01:00:00Z' }],
        overdue: [], unresolved: [], judgments: [],
      },
      meta: { display_state: 'ok' },
    };
    const updatedStats = {
      ...firstStats,
      previews: {
        ...firstStats.previews,
        due: [{ id: 'c2', text: '后台刷新后的新承诺', owner: '李四', meetingId: 'm2', date: '2026-12-15T02:00:00Z' }],
      },
    };

    mnMocks.getTodayStats.mockResolvedValueOnce(firstStats);
    mnMocks.getRecentMeetings.mockResolvedValue({ items: [], meta: { display_state: 'empty' } });

    function App({ scopeKey }: { scopeKey: string }) {
      const [show, setShow] = useState(true);
      return (
        <ViewCacheProvider key={scopeKey} scopeKey={scopeKey}>
          <button type="button" data-testid="toggle" onClick={() => setShow((v) => !v)}>toggle</button>
          {show && <MemoryRouter><MeetingToday /></MemoryRouter>}
        </ViewCacheProvider>
      );
    }

    await act(async () => {
      root = create(<App scopeKey="u1:ws-a" />);
    });
    expect(visibleText(root!)).toContain('旧缓存承诺');

    // 卸载后再挂载（同工作区），新请求仍在 pending 时立即命中缓存，不闪 loading 骨架
    let resolveBgStats!: (v: unknown) => void;
    mnMocks.getTodayStats.mockReturnValueOnce(new Promise((r) => { resolveBgStats = r; }));
    const toggle = () => root!.root.findByProps({ 'data-testid': 'toggle' });
    await act(async () => { toggle().props.onClick(); });
    await act(async () => { toggle().props.onClick(); });

    expect(visibleText(root!)).toContain('旧缓存承诺');
    expect(root!.root.findAllByProps({ role: 'status', 'aria-busy': 'true' })).toHaveLength(0);

    // 后台刷新回来后无感更新为最新数据
    await act(async () => { resolveBgStats(updatedStats); });
    expect(visibleText(root!)).toContain('后台刷新后的新承诺');

    // 切换到另一个工作区时绝不复用 ws-a 缓存
    authState.currentWorkspace = { id: 'ws-b', name: '工作区乙', slug: 'ws-b', role: 'owner' };
    mnMocks.getTodayStats.mockReturnValueOnce(new Promise(() => {}));
    mnMocks.getRecentMeetings.mockReturnValueOnce(new Promise(() => {}));
    await act(async () => {
      root!.update(<App scopeKey="u1:ws-b" />);
    });
    expect(visibleText(root!)).not.toContain('后台刷新后的新承诺');
    expect(root!.root.findAllByProps({ role: 'status', 'aria-busy': 'true' }).length).toBeGreaterThanOrEqual(1);

    // 校验 createViewCacheStore 按前缀失效能力
    const store = createViewCacheStore('u1:ws-a');
    store.set('meeting:library:active', [1]);
    store.set('meeting:library:archived', [2]);
    store.set('kb:overview:graph', { a: 1 });
    store.invalidate('meeting:library:');
    expect(store.get('meeting:library:active')).toBeUndefined();
    expect(store.get('meeting:library:archived')).toBeUndefined();
    expect(store.get('kb:overview:graph')?.data).toEqual({ a: 1 });
  });
});
