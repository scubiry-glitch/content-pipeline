// _axisShared.tsx — DimShell + ScopePill / RunBadge / CrossAxisLink (原型级交互)
// 原型来源：
//   - DimShell：dimensions-people.jsx
//   - ScopePill / RunBadge / CrossAxisLink：main-shell.jsx L463-868

import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, RotateCw } from 'lucide-react';
import { Icon, MonoMeta, SectionLabel, MockBadge } from './_atoms';
import { axisKnowledgeLink } from '../../shared/appLinks';
import { useMeetingScope } from './_scopeContext';
import { ScopePill, ScopeSelection } from './AxisScopeControls';
import type { AxisTab } from '../../apps/meeting/axisTabs';
import { ledgerFor, WorkspaceLedger } from './WorkspaceLedger';
export { ScopePill };
import { AxisVersionPanel } from './AxisVersionPanel';
import { meetingNotesApi } from '../../api/meetingNotes';
import { useForceMock } from './_mockToggle';
import { useIsMobile } from '../../shared/useIsMobile';
import { AxisSourceIndicator } from '../../apps/meeting/review/AxisSourceIndicator';

export type AxisName = '人物' | '项目' | '知识' | '会议本身' | '纵向视图 · 跨会议';

export function useAxisTab(tabs: AxisTab[]): [string, (next: string) => void] {
  const [params, setParams] = useSearchParams();
  const current = tabs.find(tab => tab.id === params.get('tab')) ?? tabs[0];
  const select = (id: string) => {
    const next = new URLSearchParams(params);
    next.set('tab', id);
    next.delete('version');
    if (id !== 'blind_spots') next.delete('personId');
    setParams(next);
  };
  return [current.id, select];
}

function axisColorFor(axis: string): string {
  if (axis === '人物') return 'var(--accent)';
  if (axis === '项目') return 'var(--teal)';
  if (axis === '知识') return 'var(--amber)';
  return 'var(--ink)';
}

// ── CrossAxisLink · 跨轴线索弹层 ────────────────────────────────

const CROSSAXIS_RELATED: Record<string, { targetAxis: string; targetLabel: string; detail: string; count: number; to: string }[]> = {
  '人物': [
    { targetAxis: '项目', targetLabel: '项目轴 · 风险热度', detail: '张总 3 个挂名项目全部亮红灯',       count: 3, to: '/meeting/axes/projects' },
    { targetAxis: '知识', targetLabel: '知识轴 · 认知偏差', detail: '其发言触发 4 次 anchoring bias',     count: 4, to: '/meeting/axes/knowledge' },
    { targetAxis: '纵向', targetLabel: '纵向 · 信念漂移',   detail: '对「推理层」的判断从 +0.7 降到 −0.2', count: 1, to: '/meeting/longitudinal' },
  ],
  '项目': [
    { targetAxis: '人物', targetLabel: '人物轴 · 承诺兑现', detail: '3 位 steward 兑现率均 <50%',         count: 3, to: '/meeting/axes/people' },
    { targetAxis: '知识', targetLabel: '知识轴 · 反事实',   detail: '2 条被否决的路径现在重新相关',         count: 2, to: '/meeting/axes/knowledge' },
    { targetAxis: '会议', targetLabel: '会议轴 · 必要性',   detail: '最近 4 场会议中 2 场标记「低必要」',   count: 2, to: '/meeting/axes/meta' },
  ],
  '知识': [
    { targetAxis: '人物', targetLabel: '人物轴 · 发言质量', detail: '引用率最高的 3 位的心智模型覆盖',     count: 3, to: '/meeting/axes/people' },
    { targetAxis: '知识', targetLabel: '知识轴 · 假设清单', detail: 'J-01 判断关联 5 条未验证假设',        count: 5, to: axisKnowledgeLink('assumptions') },
  ],
  '会议本身': [
    { targetAxis: '人物', targetLabel: '人物轴 · 沉默信号', detail: '低质量会议中的普遍沉默者',            count: 2, to: '/meeting/axes/people' },
    { targetAxis: '项目', targetLabel: '项目轴 · 开放问题', detail: '高情绪温度 → 12 条未决问题',          count: 12, to: '/meeting/axes/projects' },
  ],
  '纵向视图 · 跨会议': [
    { targetAxis: '人物', targetLabel: '人物轴 · 角色演化', detail: '角色切换最频繁的 2 位',              count: 2, to: '/meeting/axes/people' },
    { targetAxis: '知识', targetLabel: '知识轴 · 心智命中', detail: '命中率 >70% 的 3 个心智模型',        count: 3, to: '/meeting/axes/knowledge' },
  ],
};

const AXIS_TONE: Record<string, string> = {
  '人物': 'var(--accent)', '项目': 'var(--teal)', '知识': 'var(--amber)',
  '会议': 'var(--ink)', '纵向': 'var(--ink-2)',
};

// AxisName(中文) → 后端 axis(英文 enum)
const CN_AXIS_TO_API: Record<string, 'people' | 'projects' | 'knowledge' | 'meta'> = {
  '人物': 'people',
  '项目': 'projects',
  '知识': 'knowledge',
  '会议本身': 'meta',
};

/** 给 view A/B/C 顶栏复用：相同弹层逻辑、相同数据源 */
export function CrossAxisLinkInline(props: { axis: AxisName }) {
  return <CrossAxisLink {...props} />;
}

function CrossAxisLink({ axis }: { axis: AxisName }) {
  const [open, setOpen] = useState(false);
  // 窄屏：按钮不一定贴右边，absolute 右对齐会被左侧裁掉，改为 fixed 左右各留 12px
  const [narrowTop, setNarrowTop] = useState<number | null>(null);
  const navigate = useNavigate();
  // 双数据源：优先 meetingId（view A/B/C 路由 /meeting/:id/...），
  // 没有时退到 scope context（axis 聚合页 /meeting/axes/* 没 :id）
  const { id: meetingId } = useParams<{ id: string }>();
  const scope = useMeetingScope();
  const forceMock = useForceMock();
  const apiAxis = CN_AXIS_TO_API[axis as string];
  const [apiItems, setApiItems] = useState<Array<{
    targetAxis: string; label: string; targetLabel?: string; detail: string; count: number; to: string;
    anchor?: { kind: string; ids: string[] };
  }> | null>(null);
  const [apiState, setApiState] = useState<'idle' | 'loading' | 'ok' | 'empty' | 'error'>('idle');

  useEffect(() => {
    if (forceMock || !apiAxis) { setApiItems(null); setApiState('idle'); return; }
    let active = true;
    setApiItems(null);
    setApiState('loading');
    const promise = meetingId
      ? meetingNotesApi.getCrossAxisClues(meetingId, apiAxis)
      : meetingNotesApi.getCrossAxisCluesByScope({
          axis: apiAxis,
          scopeKind: scope?.kind?.toLowerCase(),
          // scope.kindId === 'all' 时不传 scopeId（端点跨全库）
          ...(scope?.kindId !== 'all' && scope?.effectiveScopeId
              ? { scopeId: scope.effectiveScopeId } : {}),
        });
    promise
      .then((r) => {
        if (!active) return;
        // 线索里仍携带原项目轴地址。单场线索保留原会议落点，分组线索转到新页签。
        setApiItems((r.items ?? []).map(item => item.anchor?.kind === 'assumptions'
          ? { ...item, targetAxis: '知识', label: '知识轴 · 假设清单',
              to: meetingId ? item.to : axisKnowledgeLink('assumptions') }
          : item));
        setApiState((r.items?.length ?? 0) > 0 ? 'ok' : 'empty');
      })
      .catch(() => { if (active) setApiState('error'); });
    return () => { active = false; };
  }, [forceMock, meetingId, apiAxis, scope?.kind, scope?.kindId, scope?.effectiveScopeId]);

  const fallback = CROSSAXIS_RELATED[axis] ?? CROSSAXIS_RELATED['人物'];
  const related = (apiItems && apiItems.length > 0) ? apiItems : (forceMock ? fallback : []);
  return (
    <div style={{ position: 'relative' }}>
      <button
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setNarrowTop(window.innerWidth < 500 ? rect.bottom + 6 : null);
          setOpen((o) => !o);
        }}
        title="此轴与其他轴的跨维线索"
        style={{
          display: 'flex', alignItems: 'center', gap: 5,
          padding: '4px 9px', border: '1px solid var(--line-2)',
          background: 'var(--paper-2)', borderRadius: 4, cursor: 'pointer',
          fontFamily: 'var(--sans)', fontSize: 11, color: 'var(--ink-2)',
        }}
      >
        <Icon name="git" size={11} />
        相关
        <span style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: 'var(--ink-4)', marginLeft: 2 }}>
          {related.length}
        </span>
      </button>
      {open && (
        <>
          <div onClick={() => setOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 40 }} />
          <div style={{
            ...(narrowTop != null
              ? { position: 'fixed' as const, top: narrowTop, left: 12, right: 12 }
              : { position: 'absolute' as const, top: 'calc(100% + 6px)', right: 0, minWidth: 340 }),
            zIndex: 41, background: 'var(--paper)', border: '1px solid var(--line)',
            borderRadius: 8, boxShadow: '0 12px 28px -12px rgba(0,0,0,0.18)',
            padding: 10, fontFamily: 'var(--sans)',
          }}>
            <div style={{
              fontFamily: 'var(--mono)', fontSize: 9.5, color: 'var(--ink-4)',
              letterSpacing: 0.4, textTransform: 'uppercase', padding: '4px 6px 8px',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            }}>
              <span>跨轴线索 · 此轴发现的问题在别处的映射</span>
              {forceMock && <MockBadge />}
            </div>
            {related.length === 0 && (
              <div style={{
                fontSize: 11.5, color: 'var(--ink-3)', lineHeight: 1.6,
                padding: '12px 12px', border: '1px dashed var(--line-2)', borderRadius: 6,
              }}>
                {apiState === 'loading' ? '加载中…'
                  : apiState === 'empty' ? '暂无相关线索'
                  : '相关线索读取失败'}
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {related.map((r, i) => {
                const tone = AXIS_TONE[r.targetAxis] ?? 'var(--ink)';
                return (
                  <button key={i} onClick={() => { setOpen(false); const to = r.to;
                    const [path, query] = to.split('?');
                    const params = new URLSearchParams(query);
                    if (scope.effectiveScopeId && /^\/meeting\/(axes\/|longitudinal|scopes)/.test(path)) {
                      params.set('scopeId', scope.effectiveScopeId);
                      navigate(path + '?' + params);
                    } else navigate(to); }} style={{
                    display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 10px',
                    border: 0, background: 'transparent', borderRadius: 5, cursor: 'pointer',
                    textAlign: 'left', fontFamily: 'var(--sans)', transition: 'background 140ms',
                  }}
                    onMouseEnter={(e) => ((e.currentTarget as HTMLButtonElement).style.background = 'var(--paper-2)')}
                    onMouseLeave={(e) => ((e.currentTarget as HTMLButtonElement).style.background = 'transparent')}>
                    <span style={{ width: 3, alignSelf: 'stretch', background: tone, borderRadius: 2, flexShrink: 0, marginTop: 2 }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink)' }}>{r.targetLabel || ('label' in r ? r.label : r.targetAxis)}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--ink-2)', marginTop: 2, lineHeight: 1.45 }}>{r.detail}</div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginLeft: 8, flexShrink: 0 }}>
                      <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: tone, fontWeight: 600 }}>{r.count}</span>
                      <span style={{ color: 'var(--ink-4)', fontSize: 11 }}>→</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ── RunBadge · hover popover ──────────────────────────────────

type RunDetail = {
  id: string; preset: string | null; strategy: string | null;
  startedAt: string; finishedAt: string; costTokens: number; costMs: number;
};

function RunBadge({ axis, centerUrl, onRegenerate }: {
  axis: AxisName; centerUrl: string; onRegenerate?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [showVersions, setShowVersions] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const navigate = useNavigate();
  const scope = useMeetingScope();
  const [versionLabel, setVersionLabel] = useState<string | null>(null);
  const [prevLabel, setPrevLabel] = useState<string | null>(null);
  const [runDetail, setRunDetail] = useState<RunDetail | null>(null);

  const axisQuery = { '人物': 'people', '项目': 'projects', '知识': 'knowledge', '会议本身': 'meta', '纵向视图 · 跨会议': 'longitudinal' }[axis];
  const backendAxis = AXIS_BACKEND_ID[axis];
  const versionsSupported = backendAxis !== 'longitudinal';
  const versionsUrl = '/meeting/generation-center?' + new URLSearchParams({
    tab: 'versions', axis: axisQuery, scopeId: scope.effectiveScopeId,
  });

  useEffect(() => {
    if (!versionsSupported) return;
    let cancelled = false;
    meetingNotesApi.listVersions(scope.kindId, backendAxis, scope.effectiveScopeId, 2)
      .then(async (r) => {
        if (cancelled) return;
        const items: any[] = r?.items ?? [];
        const latest = items[0] ?? null;
        const prev   = items[1] ?? null;
        setVersionLabel(latest?.versionLabel ?? null);
        setPrevLabel(prev?.versionLabel ?? null);
        if (latest?.runId) {
          const run = await meetingNotesApi.getRun(latest.runId).catch(() => null);
          if (!cancelled && run) setRunDetail(run as RunDetail);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [backendAxis, scope.kindId, scope.effectiveScopeId, versionsSupported]);

  const version  = versionLabel ?? '—';
  const time     = runDetail?.startedAt
    ? new Date(runDetail.startedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : '—';
  const duration = runDetail?.costMs
    ? (() => { const s = Math.round(runDetail.costMs / 1000); return s < 60 ? `${s}s` : `${Math.floor(s/60)}m ${s%60}s`; })()
    : null;
  const costTokens = runDetail?.costTokens ? runDetail.costTokens.toLocaleString() : null;
  const runId    = runDetail?.id?.slice(0, 8) ?? '—';

  function mouseEnter() {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => setOpen(true), 180);
  }
  function mouseLeave() {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => setOpen(false), 260);
  }
  useEffect(() => () => { if (hoverTimer.current) clearTimeout(hoverTimer.current); }, []);

  return (
    <>
      <div style={{ position: 'relative' }} onMouseEnter={mouseEnter} onMouseLeave={mouseLeave}>
        <button
          title="查看历史版本"
          onClick={() => navigate(versionsUrl)}
          style={{
            display: 'flex', alignItems: 'center', gap: 6,
            padding: '4px 8px', border: '1px solid var(--line-2)',
            background: 'var(--paper)', borderRadius: 4, cursor: 'pointer',
            fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--ink-3)',
            letterSpacing: 0.3,
          }}
        >
          {versionLabel && <span style={{ width: 6, height: 6, borderRadius: 99, background: 'var(--teal)' }} />}
          {versionLabel ? version + ' · ' + time : '版本记录'}
        </button>

        {open && (
          <div style={{
            position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 39,
            minWidth: 300, background: 'var(--paper)', border: '1px solid var(--line)',
            borderRadius: 8, boxShadow: '0 12px 28px -12px rgba(0,0,0,0.2)',
            padding: '14px 16px', fontFamily: 'var(--sans)',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <div style={{
                fontFamily: 'var(--mono)', fontSize: 10, letterSpacing: 0.4,
                padding: '2px 7px', borderRadius: 3, background: 'var(--ink)', color: 'var(--paper)',
              }}>{runDetail?.id ? <Link style={{ color: 'inherit' }} to={'/meeting/generation-center?run=' + encodeURIComponent(runDetail.id)}>{runId}</Link> : '版本记录'}</div>
              <div style={{ fontFamily: 'var(--serif)', fontSize: 14, fontWeight: 600, letterSpacing: '-0.003em' }}>
                {axis} · {version}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 12px', fontSize: 11.5, lineHeight: 1.55 }}>
              <span style={{ color: 'var(--ink-4)', fontFamily: 'var(--mono)', fontSize: 10 }}>范围</span>
              <span style={{ color: 'var(--ink)' }}>{scope.kind} · {scope.label}</span>
              {runDetail?.preset && <>
                <span style={{ color: 'var(--ink-4)', fontFamily: 'var(--mono)', fontSize: 10 }}>配置</span>
                <span style={{ color: 'var(--ink)' }}>{runDetail.preset}{runDetail.strategy ? ` · ${runDetail.strategy}` : ''}</span>
              </>}
              {costTokens && <>
                <span style={{ color: 'var(--ink-4)', fontFamily: 'var(--mono)', fontSize: 10 }}>消耗</span>
                <span style={{ color: 'var(--ink)' }}>{costTokens} tokens{duration ? ` · ${duration}` : ''}</span>
              </>}
              {time !== '—' && <>
                <span style={{ color: 'var(--ink-4)', fontFamily: 'var(--mono)', fontSize: 10 }}>开始时间</span>
                <span style={{ color: 'var(--ink)' }}>{time}</span>
              </>}
            </div>

            {prevLabel && (
              <div style={{
                marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--line-2)',
                fontSize: 11, fontFamily: 'var(--mono)', color: 'var(--ink-4)',
              }}>
                上一版本：{prevLabel} · 版本对比请前往生成中心
              </div>
            )}

            <div style={{ marginTop: 12, display: 'flex', gap: 6 }}>
              {onRegenerate && (
                <button onClick={() => { setOpen(false); onRegenerate(); }} style={{
                  padding: '7px 10px', fontSize: 11.5, fontFamily: 'var(--sans)',
                  border: '1px solid var(--line)', background: 'var(--paper)', color: 'var(--ink-2)',
                  borderRadius: 4, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5,
                }}>↻ 重算</button>
              )}
              {versionsSupported && scope.kindId === 'project' && (
                <button onClick={() => { setOpen(false); setShowVersions(true); }} style={{
                  padding: '7px 10px', fontSize: 11.5, fontFamily: 'var(--sans)',
                  border: '1px solid var(--line)', background: 'var(--paper)', color: 'var(--ink-2)',
                  borderRadius: 4, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5,
                }}>📚 版本</button>
              )}
              <button onClick={() => navigate(centerUrl)} style={{
                flex: 1, padding: '7px 10px', fontSize: 11.5, fontFamily: 'var(--sans)',
                border: '1px solid var(--ink)', background: 'var(--ink)', color: 'var(--paper)',
                borderRadius: 4, cursor: 'pointer',
              }}>生成中心 →</button>
            </div>
          </div>
        )}
      </div>
      {showVersions && (
        <AxisVersionPanel axis={backendAxis} scopeKind="project" onClose={() => setShowVersions(false)} />
      )}
    </>
  );
}

// ── DimShell ─────────────────────────────────────────────────

// 中文 axis label → 后端 canonical id（与 axes/registry.ts AXIS_SUBDIMS 一致）
const AXIS_BACKEND_ID: Record<AxisName, string> = {
  '人物': 'people',
  '项目': 'projects',
  '知识': 'knowledge',
  '会议本身': 'meta',
  '纵向视图 · 跨会议': 'longitudinal',
};

export function DimShell({
  axis, tabs: axisTabs, tab, setTab, children, onOpenRegenerate, mock, version, scopeLabel,
}: {
  axis: AxisName;
  tabs: AxisTab[];
  tab: string;
  setTab: (id: string) => void;
  children: ReactNode;
  onOpenRegenerate?: () => void;
  mock?: boolean;
  /** URL ?version= 值，显示在标题栏 */
  version?: string;
  /** URL ?scopeId= 对应的名称（可选，用于显示当前作用域） */
  scopeLabel?: string;
}) {
  const axisColor = axisColorFor(axis);
  const scope = useMeetingScope();
  const scoped = Boolean(scope.effectiveScopeId && !scope.unavailable);
  const ledger = ledgerFor(tab);
  const management = tab === 'manage';
  const tabs = axisTabs.filter(item => (item.id === 'manage') === management);
  const title = management ? '分组人物管理' : axis === '纵向视图 · 跨会议' ? '跨会演变'
    : axis === '会议本身' ? axis : axis + '轴';
  // 假设从知识轴阅读，既有快照、版本与分析任务属于项目数据。
  const dataAxis = tab === 'assumptions' ? '项目' : axis;
  const source = tabs.find(item => item.id === tab)?.source;

  const showContent = scoped || mock || axis === '会议本身';
  const showTools = scoped && !management && axis !== '纵向视图 · 跨会议' && !mock;
  const content = showContent ? children
    : !ledger || scope.unavailable || scope.loading ? <ScopeSelection />
    : <WorkspaceLedger key={ledger} kind={ledger} />;
  const centerParams = new URLSearchParams({ tab: 'queue' });
  if (axis !== '纵向视图 · 跨会议') centerParams.set('axis', AXIS_BACKEND_ID[dataAxis]);
  if (scoped) centerParams.set('scopeId', scope.effectiveScopeId);
  const centerUrl = '/meeting/generation-center?' + centerParams;
  const regenerate = !mock && !management && !scope.loading && !scope.unavailable && !scope.failed && axis !== '纵向视图 · 跨会议'
    ? onOpenRegenerate : undefined;
  const tools = showTools && (
    <Fragment key={scope.effectiveScopeId + dataAxis}>
      <CrossAxisLink axis={dataAxis} />
      <RunBadge axis={dataAxis} centerUrl={centerUrl} onRegenerate={regenerate} />
    </Fragment>
  );
  const isMobile = useIsMobile(767);
  const compact = useIsMobile(1050);

  const axisTitle = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
      <div style={{
        width: 34, height: 34, borderRadius: 7, flexShrink: 0,
        background: 'var(--paper-2)', border: '1px solid var(--line-2)',
        borderLeft: `3px solid ${axisColor}`,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontFamily: 'var(--serif)', fontSize: 16, fontWeight: 600, color: 'var(--ink)',
      }}>{title[0]}</div>
      <div style={{ minWidth: 0 }}>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontFamily: 'var(--serif)', fontSize: 18, fontWeight: 600, letterSpacing: '-0.005em', marginTop: -2 }}>
          {title}
          {mock && <MockBadge />}
          {version && (
            <span style={{
              fontFamily: 'var(--mono)', fontSize: 10, fontWeight: 500, letterSpacing: '0.04em',
              padding: '2px 7px', borderRadius: 4,
              background: 'var(--amber-soft)', color: 'oklch(0.38 0.09 75)',
              border: '1px solid oklch(0.85 0.07 75)',
            }}>{version}</span>
          )}
          {scopeLabel && (
            <span style={{
              fontFamily: 'var(--sans)', fontSize: 11, fontWeight: 400,
              color: 'var(--ink-3)', marginLeft: 2,
            }}>· {scopeLabel}</span>
          )}
        </div>
      </div>
    </div>
  );

  // 手机端切换后把当前页签滚动到可见位置。
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const tabStrip = tabs.length > 1 && (
    <div className={isMobile ? undefined : 'mn-axis-tabs'} data-count={tabs.length} style={{
      width: 'max-content', maxWidth: isMobile ? undefined : '100%', flexWrap: isMobile ? 'nowrap' : 'wrap',
      display: isMobile ? 'flex' : undefined, gap: 2, border: '1px solid var(--line)', borderRadius: 6, padding: 2,
      flexShrink: 0,
      ...(isMobile ? {
        // mobile: 每个 tab snap 到中央，整条 strip 占满父滚动容器
        scrollSnapAlign: 'start' as const,
      } : {}),
    }}>
      {tabs.map((t, idx) => {
        const active = t.id === tab;
        return (
          <button
            key={t.id}
            ref={(el) => { tabRefs.current[idx] = el; }}
            aria-pressed={active}
            data-tab-id={t.id}
            onClick={() => setTab(t.id)}
            title={t.sub}
            style={{
              minHeight: isMobile ? 42 : 34, padding: isMobile ? '7px 12px' : tabs.length > 6 ? '6px 10px' : '6px 13px',
              border: 0, borderRadius: 4, fontSize: 12.5,
              background: active ? 'var(--ink)' : 'transparent',
              color: active ? 'var(--paper)' : 'var(--ink-2)',
              cursor: 'pointer', fontWeight: active ? 600 : 450,
              fontFamily: 'var(--sans)', display: 'flex', alignItems: 'center', gap: 6,
              whiteSpace: 'nowrap', flexShrink: 0,
              ...(isMobile ? {
                scrollSnapAlign: 'center' as const,
                scrollSnapStop: 'always' as const,
              } : {}),
            }}>
            <Icon name={t.icon} size={12} />{t.label}
          </button>
        );
      })}
    </div>
  );

  // mobile-only: 滚动容器 ref + active 自动居中 + 左右渐隐显隐
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [edgeState, setEdgeState] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });
  const recomputeEdges = () => {
    const el = scrollerRef.current;
    if (!el) return;
    const { scrollLeft, scrollWidth, clientWidth } = el;
    setEdgeState({
      left: scrollLeft > 4,
      right: scrollLeft + clientWidth < scrollWidth - 4,
    });
  };
  useEffect(() => {
    if (!isMobile) return;
    // active tab 自动 smooth-scroll 到中央
    const idx = tabs.findIndex((t) => t.id === tab);
    const btn = tabRefs.current[idx];
    if (btn && typeof btn.scrollIntoView === 'function') {
      btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
    // 居中后 edge state 也会变，下一帧重算
    const frame = requestAnimationFrame(recomputeEdges);
    return () => cancelAnimationFrame(frame);
  }, [tab, isMobile]);
  useEffect(() => {
    if (!isMobile) return;
    recomputeEdges();
    const el = scrollerRef.current;
    if (!el) return;
    const onScroll = () => recomputeEdges();
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', recomputeEdges);
    return () => {
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', recomputeEdges);
    };
  }, [isMobile]);

  const actions = !mock && <div className="mn-analysis-actions">
    {regenerate && <button type="button" aria-label="重算" onClick={regenerate}>
      <RotateCw size={14} aria-hidden />重算
    </button>}
    <Link to={centerUrl} aria-label="生成中心">生成中心<ArrowUpRight size={14} aria-hidden /></Link>
  </div>;

  const subLabel = tabs.find((t) => t.id === tab)?.sub;

  return (
    <div style={{
      width: '100%', maxWidth: '100vw', height: '100%', background: 'var(--paper)',
      display: 'grid',
      gridTemplateColumns: 'minmax(0, 1fr)',
      gridTemplateRows: 'auto minmax(0, 1fr)', color: 'var(--ink)',
      fontFamily: 'var(--sans)', overflow: 'hidden',
    }}>
      {isMobile ? (
        <header style={{ borderBottom: '1px solid var(--line-2)' }}>
          {/* Row 1: axis title + regenerate */}
          <div style={{
            display: 'flex', alignItems: 'center', gap: 10, padding: '8px 14px',
            minHeight: 48,
          }}>
            {axisTitle}
            {actions}
          </div>
          {/* Row 2: tab strip — snap-scroll + 自动居中 + 左右渐隐 + 位置点 */}
          <div style={{ position: 'relative' }}>
            <div
              ref={scrollerRef}
              className="mp-scroll-h"
              style={{
                overflowX: 'auto', overflowY: 'hidden',
                padding: '0 14px 8px', WebkitOverflowScrolling: 'touch',
                scrollSnapType: 'x proximity',
              }}
            >
              {tabStrip}
            </div>
            {/* 左渐隐 */}
            <div style={{
              position: 'absolute', left: 0, top: 0, bottom: 8, width: 18,
              background: 'linear-gradient(to right, var(--paper), transparent)',
              pointerEvents: 'none',
              opacity: edgeState.left ? 1 : 0,
              transition: 'opacity 180ms ease',
            }} />
            {/* 右渐隐 */}
            <div style={{
              position: 'absolute', right: 0, top: 0, bottom: 8, width: 18,
              background: 'linear-gradient(to left, var(--paper), transparent)',
              pointerEvents: 'none',
              opacity: edgeState.right ? 1 : 0,
              transition: 'opacity 180ms ease',
            }} />
          </div>
          {/* 位置点：tabs ≥ 4 个才显，每个点对应一个 tab，激活态用 ink */}
          {tabs.length >= 4 && (
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              gap: 5, padding: '0 14px 6px',
            }}>
              {tabs.map((t, i) => {
                const active = t.id === tab;
                return (
                  <button
                    key={t.id}
                    onClick={() => setTab(t.id)}
                    aria-label={`跳到 ${t.label}`}
                    style={{
                      width: active ? 16 : 5, height: 5, borderRadius: 99, border: 0,
                      background: active ? 'var(--ink)' : 'var(--ink-4)',
                      opacity: active ? 1 : 0.45,
                      cursor: 'pointer', padding: 0,
                      transition: 'width 200ms ease, opacity 200ms ease, background 200ms ease',
                    }}
                  />
                );
              })}
            </div>
          )}
          {/* Row 3: sub label + meta controls (flex wrap so popovers don't get clipped) */}
          <div style={{
            display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
            padding: '6px 14px 8px',
            borderTop: '1px solid var(--line-2)',
          }}>
            {subLabel && (
              <span style={{ fontSize: 11.5, color: 'var(--ink-3)', flexShrink: 0, whiteSpace: 'nowrap' }}>
                {subLabel}
              </span>
            )}
            <div style={{
              marginLeft: 'auto', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap',
              justifyContent: 'flex-end',
            }}>
              {tools}
            </div>
          </div>
        </header>
      ) : (
        // Desktop: 两行布局 — Row1 标题 + 跨轴/RunBadge,Row2 tab strip + 当前 sub label
        // 单行布局在 6-tab 轴(项目轴)上 tabs 拥挤,拆两行后给 tabs 整行空间
        <header style={{
          display: 'flex', flexDirection: 'column',
          borderBottom: '1px solid var(--line-2)',
        }}>
          {/* Row 1: 轴标题 · ScopePill · 跨轴 / RunBadge
              ScopePill 从 MeetingShell header 收编进来,axis 页面桌面端外层 header 已隐藏,
              避免 3 row 堆叠 */}
          <div style={{
            display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
            padding: compact ? '10px 16px 8px' : '10px 28px 8px',
            minHeight: 52,
          }}>
            {axisTitle}
            <div className="mn-analysis-toolbar">
              <ScopePill />
              {!compact && tools}
              {actions}
            </div>
          </div>
          {tabStrip && <div className="mn-axis-row" style={{
            display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 14px',
            padding: compact ? '0 16px 10px' : '0 28px 10px',
            minWidth: 0,
          }}>
            {tabStrip}
            {!compact && tabs.length <= 6 && subLabel && (
              <span style={{
                fontSize: 12, color: 'var(--ink-3)',
                fontFamily: 'var(--sans)',
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                minWidth: 0,
              }}>
                {subLabel}
              </span>
            )}
            {!compact && showTools && ledger && <div style={{ marginLeft: 'auto', flexShrink: 0 }}>
              <AxisSourceIndicator key={scope.effectiveScopeId + tab} kind={ledger} sourceRefs={source?.refs} />
            </div>}
          </div>}
          {compact && showTools && <div className="mn-analysis-meta">
            {ledger && <AxisSourceIndicator key={scope.effectiveScopeId + tab} kind={ledger} sourceRefs={source?.refs} />}
            {tools}
          </div>}
        </header>
      )}

      <div style={{
        overflowY: 'auto', overflowX: 'auto',
        width: '100%', minWidth: 0,
      }} key={scope.effectiveScopeId + ':' + tab}>
        {scope.failed && !scope.unavailable && <div role="alert" style={{ margin: 16, fontSize: 13 }}>部分范围读取失败。 <button onClick={scope.retry}>重试</button></div>}
        {content}
      </div>
    </div>
  );
}

// ── Regenerate overlay wrapper — 浮层容器（共享给 5 个使用 DimShell 的页面） ──

export function RegenerateOverlay({
  open, onClose, children,
}: { open: boolean; onClose: () => void; children: ReactNode }) {
  if (!open) return null;
  return (
    <div
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      style={{
        position: 'fixed', inset: 0, zIndex: 50,
        background: 'rgba(30, 28, 26, 0.45)',
        display: 'flex', alignItems: 'stretch', justifyContent: 'flex-end',
      }}
    >
      <div style={{
        width: 'min(920px, 94vw)', height: '100%',
        background: 'var(--paper)', boxShadow: '-20px 0 40px -10px rgba(0,0,0,0.2)',
        display: 'flex', flexDirection: 'column', position: 'relative',
      }}>
        <button onClick={onClose} title="关闭" aria-label="关闭重算面板" style={{
          position: 'absolute', top: 14, right: 16, zIndex: 2,
          border: '1px solid var(--line)', background: 'var(--paper)', borderRadius: 4,
          width: 28, height: 28, cursor: 'pointer',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          color: 'var(--ink-2)',
        }}>
          <Icon name="x" size={14} />
        </button>
        <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
          {children}
        </div>
      </div>
    </div>
  );
}

// ── Shared callout / stat cells (unchanged) ──────────────────

export function CalloutCard({
  title, children, tone = 'ink',
}: { title: string; children: ReactNode; tone?: 'ink' | 'accent' | 'teal' }) {
  const bg = tone === 'accent' ? 'var(--accent-soft)' : tone === 'teal' ? 'var(--teal-soft)' : 'var(--paper-2)';
  const bd = tone === 'accent' ? 'oklch(0.85 0.07 40)' : tone === 'teal' ? 'oklch(0.85 0.05 200)' : 'var(--line-2)';
  return (
    <div style={{ background: bg, border: `1px solid ${bd}`, borderRadius: 6, padding: '14px 16px' }}>
      <SectionLabel>{title}</SectionLabel>
      <div style={{ fontSize: 13, lineHeight: 1.6, marginTop: 8, color: 'var(--ink-2)', fontFamily: 'var(--serif)' }}>
        {children}
      </div>
    </div>
  );
}

export function AxisLoadingSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div style={{ padding: '24px 32px 36px' }}>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} style={{
          height: i === 0 ? 20 : 52,
          background: 'var(--paper-2)', borderRadius: 5, marginBottom: 10,
          opacity: Math.max(0.3, 1 - i * 0.18),
        }} />
      ))}
    </div>
  );
}

export function StatCell({ l, v }: { l: string; v: string | number }) {
  return (
    <div style={{ padding: '8px 10px', background: 'var(--paper)', border: '1px solid var(--line-2)', borderRadius: 5 }}>
      <div style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: 0.3 }}>{l}</div>
      <div style={{ fontFamily: 'var(--serif)', fontSize: 18, fontWeight: 600, marginTop: 2, letterSpacing: '-0.01em' }}>{v}</div>
    </div>
  );
}

export function BigStat({ label, v, accent }: { label: string; v: string | number; accent?: boolean }) {
  return (
    <div style={{ textAlign: 'right' }}>
      <MonoMeta style={{ fontSize: 9.5 }}>{label}</MonoMeta>
      <div style={{
        fontFamily: 'var(--serif)', fontSize: 22, fontWeight: 600,
        color: accent ? 'var(--accent)' : 'var(--ink)', letterSpacing: '-0.01em',
      }}>{v}</div>
    </div>
  );
}
