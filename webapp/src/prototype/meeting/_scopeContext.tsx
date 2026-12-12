// MeetingScopeContext — /meeting/* 全局作用域状态
// 被 MeetingShell 包裹；DimShell（ScopePill/RunBadge/CrossAxisLink）、LongitudinalView 消费
// 选择由 URL 驱动，工作区切换时父级重新挂载。

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { meetingNotesApi } from '../../api/meetingNotes';
import { useForceMock } from './_mockToggle';

export type ScopeKind = 'LIBRARY' | 'PROJECT' | 'CLIENT' | 'TOPIC';

export interface ScopeInstance {
  id: string;
  label: string;
  meta: string;
}

export interface ScopeKindGroup {
  id: string;      // 'all' | 'project' | 'client' | 'topic'（URL/path 用的 lowercase）
  label: string;   // 全库 | 项目 | 客户 | 主题
  kind: ScopeKind; // LIBRARY | PROJECT | CLIENT | TOPIC
  instances: ScopeInstance[]; // 'all' 时 []
}

interface ScopeContextValue {
  kindId: string;       // 当前 kind id ('all' / 'project' / ...)
  instanceId: string;   // 当前 instance id ('all' / 'p-ai-q2' / ...)
  /** 空串代表未选具体范围，禁止拿项目列表首项作为全库数据。 */
  unavailable: boolean;
  failed: boolean;
  retry: () => void;
  effectiveScopeId: string;
  kind: ScopeKind;
  label: string;
  meta: string;
  kinds: ScopeKindGroup[];
  loading: boolean;
  setKind: (kindId: string) => void;
  setInstance: (kindId: string, instanceId: string) => void;
}

// MOCK_KINDS: 仅 forceMock=true 时使用. API 模式下用 EMPTY_KINDS, 不再回退 mock.
const MOCK_KINDS: ScopeKindGroup[] = [
  { id: 'all',     label: '全库', kind: 'LIBRARY', instances: [] },
  { id: 'project', label: '项目', kind: 'PROJECT', instances: [
    { id: 'p-ai-q2', label: 'AI 基础设施 · Q2 加配', meta: '11 meetings · 42 days' },
    { id: 'p-hw-h1', label: '消费硬件 · 2026 H1',    meta: '8 meetings · 88 days' },
    { id: 'p-ic',    label: '投委会 · 周例会',        meta: '14 meetings · 14 weeks' },
  ]},
  { id: 'client',  label: '相关方', kind: 'CLIENT', instances: [
    { id: 'c-lpA', label: '远翎资本 LP-A', meta: '6 meetings' },
    { id: 'c-lpB', label: '鼎蓝家办 LP-B', meta: '4 meetings' },
  ]},
  { id: 'topic',   label: '主题', kind: 'TOPIC', instances: [
    { id: 't-infer',   label: '推理层加码',       meta: '9 meetings · 跨 3 项目' },
    { id: 't-lp-comm', label: 'LP 沟通节奏',      meta: '7 meetings · 跨 2 相关方' },
  ]},
];

// API 模式初始: 保留 group 骨架, instances 一律空, 等 listScopes 真实数据填充.
const EMPTY_KINDS: ScopeKindGroup[] = [
  { id: 'all',     label: '全库', kind: 'LIBRARY', instances: [] },
  { id: 'project', label: '项目', kind: 'PROJECT', instances: [] },
  { id: 'client',  label: '相关方', kind: 'CLIENT',  instances: [] },
  { id: 'topic',   label: '主题', kind: 'TOPIC',   instances: [] },
];

const ScopeCtx = createContext<ScopeContextValue | null>(null);
const kindsToLoad = EMPTY_KINDS.slice(1);
const emptyScope: ScopeContextValue = {
  kindId: 'all', instanceId: 'all', effectiveScopeId: '', kind: 'LIBRARY',
  label: '全库', meta: '', kinds: EMPTY_KINDS, loading: false, unavailable: false, failed: false,
  retry: () => {}, setKind: () => {}, setInstance: () => {},
};

export function MeetingScopeProvider({ children }: { children: ReactNode }) {
  const forceMock = useForceMock();
  return <ScopeDirectory key={forceMock ? 'demo' : 'live'} demo={forceMock}>{children}</ScopeDirectory>;
}

function ScopeDirectory({ demo, children }: { demo: boolean; children: ReactNode }) {
  // 首次进入需要范围的页面才加载，已取得的目录在本工作区内随页面切换复用。
  const [directory, setDirectory] = useState<ScopeKindGroup[] | null>(demo ? MOCK_KINDS : null);
  const [failed, setFailed] = useState(false);
  const kinds = directory ?? EMPTY_KINDS;
  const [params, setParams] = useSearchParams();
  const { pathname } = useLocation();
  const scoped = /^\/meeting\/(axes\/|longitudinal|scopes|generation-center)/.test(pathname);
  const loading = scoped && directory === null;
  const requested = scoped ? params.get('scopeId') : null;
  const group = kinds.find(g => g.instances.some(i => i.id === requested));
  const instance = group?.instances.find(i => i.id === requested);
  const unavailable = Boolean(requested && !instance && !loading);

  useEffect(() => {
    if (!loading) return;
    let cancelled = false;
    Promise.allSettled(kindsToLoad.map(g => meetingNotesApi.listScopes({ kind: g.id }))).then(results => {
      if (cancelled) return;
      setFailed(results.some(r => r.status === 'rejected' || !Array.isArray(r.value?.items)));
      setDirectory([EMPTY_KINDS[0], ...kindsToLoad.map((g, index) => {
        const result = results[index];
        const rows = result.status === 'fulfilled' && Array.isArray(result.value?.items) ? result.value.items : [];
        return {
          ...g,
          instances: rows.flatMap(row => {
            if (!row.id) return [];
            const n = row.meetingsCount ?? row.meetingCount ?? row.n;
            return [{ id: row.id, label: row.name || row.label || row.slug || '未命名', meta: n == null ? '' : n + ' 场会议' }];
          }),
        };
      })]);
    });
    return () => { cancelled = true; };
  }, [loading]);

  const setInstance = useCallback((kind: string, id: string) => {
    const target = kind === 'all' ? '' : id;
    if (target && !kinds.some(g => g.id === kind && g.instances.some(i => i.id === target))) return;
    if (!scoped) return;
    const next = new URLSearchParams(params);
    for (const key of ['scopeKind', 'scopeId', 'meetingId', 'version', 'personId']) next.delete(key);
    if (target) next.set('scopeId', target);
    setParams(next);
  }, [scoped, kinds, params, setParams]);

  const value = useMemo<ScopeContextValue>(() => ({
    ...emptyScope, kinds, loading, failed, unavailable, setInstance,
    setKind: kind => { if (kind === 'all') setInstance('all', ''); },
    retry: () => { setFailed(false); setDirectory(null); },
    ...(instance && group ? {
      kindId: group.id, instanceId: instance.id, effectiveScopeId: instance.id,
      kind: group.kind, label: instance.label, meta: instance.meta,
    } : unavailable ? { label: '范围不可用' } : {}),
  }), [kinds, instance, group, loading, failed, unavailable, setInstance]);

  return <ScopeCtx.Provider value={scoped ? value : emptyScope}>{children}</ScopeCtx.Provider>;
}

export function useMeetingScope(): ScopeContextValue {
  return useContext(ScopeCtx) ?? emptyScope;
}
