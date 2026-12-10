// webapp/src/apps/knowledge/StorylineWorkspace.tsx
// 故事线工作区（主从双栏）：左栏紧凑索引 + 右侧「线详情长卷 ⇄ 线泳道」双视图（ADR-006 A3.4）
// 长卷 = 头部(what) → 脉络(how) → 分析(so what) → 证据(附录) 的单页叙事；完整编辑视图保留在 /kb/storylines/full/:id。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useKnowledgeShell } from './KnowledgeShell';
import { useWorkspaceContext } from '../../shared';
import { growthNames, type Growth } from './graphApi';
import { knowledgeApi } from './knowledgeApi';
import { sourceKindLabel } from './sourceKinds';
import {
  storiesApi,
  type Card,
  type Detail as RichStorylineDetail,
  type StoryContext,
} from './storiesApi';
import { CausalSpine } from './CausalSpine';
import { StorylineIndexTree } from './StorylineIndexTree';
import { LaneDimensionSwitch, StorylineLineLanes, type LaneDimension } from './StorylineLineLanes';
import { StorylineAnalysisPanel } from './StorylineAnalysisPanel';
import { tidyStorylineMembers } from './storylineMembers';
import type { StorylineSynthesisView } from './storylinesModel';
import {
  mergeMemberDates,
  sortStorylineMembersByTime,
  unifyCausalEdges,
  unifyStages,
  type StorylineCausalEdge,
  type StorylineDetailData,
} from './storylinesModel';

const INK = 'var(--kb-ink, #1B242B)';
const INK2 = 'var(--kb-ink-2, #4A5561)';
const INK3 = 'var(--kb-ink-3, #6b7280)';
const LINE_SOFT = 'var(--kb-line-soft, #EAE6DB)';

const statusLabel = (status: string): string =>
  (growthNames as Record<string, string>)[status] ?? status;

const statusChipStyle = (status: string): React.CSSProperties => ({
  fontSize: 10.5,
  padding: '1px 8px',
  borderRadius: 999,
  whiteSpace: 'nowrap',
  ...(status === 'active'
    ? { color: 'var(--kb-sage, #047857)', background: 'var(--kb-sage-soft, rgba(79,122,101,0.10))' }
    : status === 'new'
      ? { color: 'var(--kb-amber, #B87B22)', background: 'var(--kb-amber-soft, rgba(184,123,34,0.10))', fontWeight: 700 }
      : { color: INK3, border: `1px solid ${LINE_SOFT}` }),
});

/** /kb/storylines/:key 旧深链 → 工作区 ?line=key（透传 scopeId；tab 深链随页签退役作废）。 */
export function StorylineDeepLinkRedirect() {
  const { id } = useParams<{ id: string }>();
  const [params] = useSearchParams();
  const next = new URLSearchParams();
  if (id) next.set('line', id);
  const scopeId = params.get('scopeId');
  if (scopeId) next.set('scopeId', scopeId);
  const qs = next.toString();
  return <Navigate to={qs ? `/kb/storylines?${qs}` : '/kb/storylines'} replace />;
}

export function StorylineWorkspace() {
  const { basePath } = useKnowledgeShell();
  const navigate = useNavigate();
  const { workspaceId } = useWorkspaceContext();
  const [params, setParams] = useSearchParams();
  const scopeId = params.get('scopeId') || undefined;
  const view: 'detail' | 'lanes' = params.get('view') === 'lanes' ? 'lanes' : 'detail';
  const selectedKey = params.get('line') ?? '';

  const [filter, setFilter] = useState('');
  const [cards, setCards] = useState<Card[]>([]);
  const [cardsLoading, setCardsLoading] = useState(false);
  const [cardsError, setCardsError] = useState<string | null>(null);
  const [detail, setDetail] = useState<StorylineDetailData | null>(null);
  const [richDetail, setRichDetail] = useState<RichStorylineDetail | null>(null);
  const [causalityEdges, setCausalityEdges] = useState<StorylineCausalEdge[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [synthesis, setSynthesis] = useState<StorylineSynthesisView | null>(null);
  const [synthGenerating, setSynthGenerating] = useState(false);
  const [synthNote, setSynthNote] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'spine' | 'analysis' | 'evidence'>('spine');
  const [laneBy, setLaneBy] = useState<LaneDimension>(() => {
    try {
      const saved = localStorage.getItem('kb_lane_by');
      return saved === 'scope' || saved === 'owner' ? saved : 'kind';
    } catch {
      return 'kind';
    }
  });
  const [indexCollapsed, setIndexCollapsed] = useState(() => {
    try {
      return localStorage.getItem('kb_index_collapsed') === '1';
    } catch {
      return false;
    }
  });

  const handleGenerateAnalysis = async () => {
    if (!effectiveKey || synthGenerating) return;
    setSynthGenerating(true);
    setSynthNote(null);
    try {
      const r = await knowledgeApi.synthesizeStoryline(effectiveKey);
      if (r.jobStatus === 'generated' || r.jobStatus === 'cached') {
        setSynthesis({
          judgment: r.judgment,
          conclusions: r.conclusions ?? [],
          keyFacts: r.keyFacts ?? [],
          fiveW2H: r.fiveW2H ?? {},
          factCheck: { claims: r.factCheck?.claims ?? [] },
          consensus: {
            agreements: r.consensus?.agreements ?? [],
            divergences: r.consensus?.divergences ?? [],
          },
          source: r.source,
        });
        setSynthNote(null);
      } else if (r.jobStatus === 'disabled') {
        setSynthNote('内容模型任务未启用：需在管理端开启 summary 任务后才能生成（联沿 worker 配置）。');
      } else if (r?.jobStatus === 'limited') {
        setSynthNote('今日生成额度已用完，明天再试。');
      } else if (!r?.jobStatus) {
        setSynthNote('未找到该线或返回异常，请刷新后重试。');
      } else {
        setSynthNote('同一线的生成任务正在进行中，稍后刷新即可看到结果。');
      }
    } catch (e) {
      setSynthNote(`生成失败：${String((e as Error)?.message ?? e)}`);
    } finally {
      setSynthGenerating(false);
    }
  };

  const storyCtx: StoryContext | null = useMemo(
    () => (workspaceId ? { workspaceId, scopeId } : null),
    [workspaceId, scopeId],
  );

  // ---- 全量卡片（30/页翻页取尽） ----
  useEffect(() => {
    if (!storyCtx) return;
    let cancelled = false;
    const controller = new AbortController();
    setCardsLoading(true);
    setCardsError(null);
    (async () => {
      try {
        const all: Card[] = [];
        for (let offset = 0; ; offset += 30) {
          const res = await storiesApi.list(storyCtx, false, '', '', offset, controller.signal);
          const items = (res.data.items as Card[]) ?? [];
          all.push(...items);
          const total = res.data.total ?? all.length;
          if (cancelled) return;
          if (all.length >= total || items.length === 0) break;
        }
        if (!cancelled) setCards(all);
      } catch (e) {
        if (!cancelled && !controller.signal.aborted) setCardsError(String((e as Error)?.message ?? e));
      } finally {
        if (!cancelled && !controller.signal.aborted) setCardsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [storyCtx]);

  // ---- 默认选中证据最厚的线并写入 URL（可分享） ----
  useEffect(() => {
    if (selectedKey || cards.length === 0) return;
    const top = [...cards].sort((a, b) => b.memberCount - a.memberCount)[0];
    if (!top) return;
    const next = new URLSearchParams(params);
    next.set('line', top.key);
    setParams(next, { replace: true });
  }, [cards, selectedKey, params, setParams]);

  const effectiveKey = selectedKey || cards[0]?.key || '';

  // ---- 选中线的详情（detail + richDetail + 因果边，局部失败安全降级） ----
  useEffect(() => {
    if (!effectiveKey) return;
    let cancelled = false;
    const controller = new AbortController();
    setDetailLoading(true);
    setDetailError(null);
    setSynthesis(null);
    setSynthNote(null);
    setDetailTab('spine');
    knowledgeApi
      .getStorylineDetail(effectiveKey)
      .then((res) => {
        if (cancelled) return;
        setDetail(res.data);
        setRichDetail(null);
        if (storyCtx) {
          storiesApi
            .detail(storyCtx, effectiveKey, controller.signal)
            .then((r) => { if (!cancelled) setRichDetail(r.data); })
            .catch(() => { if (!cancelled) setRichDetail(null); });
        }
        if (/^[0-9a-f-]{36}$/i.test(effectiveKey)) {
          knowledgeApi.getStorylineCausality(effectiveKey).then((c: unknown) => {
            if (!cancelled) {
              const edges = (c as { edges?: unknown })?.edges;
              setCausalityEdges(Array.isArray(edges) ? (edges as StorylineCausalEdge[]) : []);
            }
          }).catch(() => {});
        }
      })
      .catch((e) => {
        if (!cancelled) setDetailError(String((e as Error)?.message ?? e));
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [effectiveKey, storyCtx]);

  const mergedMembers = useMemo(
    () => (detail ? mergeMemberDates(detail.members, richDetail?.members) : []),
    [detail, richDetail],
  );
  const spineDetail = useMemo<StorylineDetailData | null>(
    () => (detail ? (richDetail ? { ...detail, members: mergedMembers } : detail) : null),
    [detail, mergedMembers, richDetail],
  );
  const unifiedEdges = useMemo(
    () => unifyCausalEdges(causalityEdges, richDetail?.causality?.edges),
    [causalityEdges, richDetail],
  );
  const unifiedStages = useMemo(() => unifyStages(richDetail?.causality?.steps), [richDetail]);
  // 显示前的整理（只影响显示，不改接口数据）：去掉标题里的文件名杂质、未来的日期按无日期处理、
  // 同线重复或同一天相似问法的成员只留一条，其余折叠在它下面（泳道和证据列表用整理后的，脉络图仍用原始成员）
  const shownMembers = useMemo(() => tidyStorylineMembers(mergedMembers), [mergedMembers]);
  const orderedMembers = useMemo(() => sortStorylineMembersByTime(shownMembers), [shownMembers]);
  const undatedShown = orderedMembers.filter((m) => !m.at).length;
  const foldedCount = mergedMembers.length - shownMembers.length;

  const toggleIndex = useCallback(() => {
    setIndexCollapsed((v) => {
      try {
        localStorage.setItem('kb_index_collapsed', v ? '0' : '1');
      } catch {
        /* ignore */
      }
      return !v;
    });
  }, []);

  const selectLine = useCallback(
    (key: string) => {
      const next = new URLSearchParams(params);
      next.set('line', key);
      setParams(next);
    },
    [params, setParams],
  );
  const switchLaneBy = useCallback((next: LaneDimension) => {
    setLaneBy(next);
    try {
      localStorage.setItem('kb_lane_by', next);
    } catch {
      /* ignore */
    }
  }, []);
  const switchView = useCallback(
    (v: 'detail' | 'lanes') => {
      const next = new URLSearchParams(params);
      if (v === 'lanes') next.set('view', 'lanes');
      else next.delete('view');
      setParams(next);
    },
    [params, setParams],
  );
  const openNode = useCallback(
    (kind: string, id: string) => {
      navigate(`${basePath}/nodes/${encodeURIComponent(id)}?kind=${encodeURIComponent(kind)}`);
    },
    [basePath, navigate],
  );

  const filteredCards = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? cards.filter((c) => c.label.toLowerCase().includes(q)) : cards;
  }, [cards, filter]);

  const card = cards.find((c) => c.key === effectiveKey) ?? null;
  const goalText = richDetail?.goal?.text?.trim() ?? '';
  const goalConfirmed = richDetail?.goal?.confirmed ?? false;

  const viewBtn = (v: 'detail' | 'lanes', label: string): React.ReactNode => (
    <button
      key={v}
      type="button"
      onClick={() => switchView(v)}
      style={{
        fontSize: 12.5,
        padding: '4px 14px',
        borderRadius: 999,
        border: `1px solid ${view === v ? 'var(--kb-ink, #1B242B)' : LINE_SOFT}`,
        background: view === v ? 'var(--kb-ink, #1B242B)' : 'transparent',
        color: view === v ? 'var(--kb-bg, #F4F1EA)' : INK2,
        fontWeight: view === v ? 600 : 400,
        cursor: 'pointer',
      }}
    >
      {label}
    </button>
  );

  const detailTabBtn = (v: 'spine' | 'analysis' | 'evidence', label: string): React.ReactNode => (
    <button
      key={v}
      type="button"
      onClick={() => setDetailTab(v)}
      aria-pressed={detailTab === v}
      style={{
        fontSize: 12,
        padding: '3px 12px',
        borderRadius: 999,
        border: `1px solid ${detailTab === v ? 'var(--kb-indigo, #395B8A)' : LINE_SOFT}`,
        background: detailTab === v ? 'var(--kb-indigo-soft, rgba(57,91,138,0.10))' : 'transparent',
        color: detailTab === v ? 'var(--kb-indigo, #395B8A)' : INK2,
        fontWeight: detailTab === v ? 600 : 400,
        cursor: 'pointer',
      }}
    >
      {label}
    </button>
  );

  return (
    <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
      {/* 左栏：紧凑索引（图谱树的导航形态）；可收窄为竖条 */}
      <aside
        aria-label="故事线索引"
        style={
          indexCollapsed
            ? {
                width: 44,
                flexShrink: 0,
                border: `1px solid ${LINE_SOFT}`,
                borderRadius: 8,
                background: 'var(--kb-surface-2, var(--kb-bg, #FAF8F3))',
                padding: '10px 0',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 10,
                position: 'sticky',
                top: 12,
                maxHeight: 'calc(100vh - 24px)',
              }
            : {
                width: 264,
                flexShrink: 0,
                border: `1px solid ${LINE_SOFT}`,
                borderRadius: 8,
                background: 'var(--kb-surface-2, var(--kb-bg, #FAF8F3))',
                padding: '8px 6px',
                position: 'sticky',
                top: 12,
                maxHeight: 'calc(100vh - 24px)',
                overflowY: 'auto',
              }
        }
      >
        {indexCollapsed ? (
          <>
            <button
              type="button"
              onClick={toggleIndex}
              aria-label="展开故事线索引"
              title="展开故事线索引"
              style={{
                font: 'inherit',
                fontSize: 13,
                color: INK2,
                background: 'transparent',
                border: `1px solid ${LINE_SOFT}`,
                borderRadius: 6,
                width: 26,
                height: 26,
                cursor: 'pointer',
              }}
            >
              ›
            </button>
            <button
              type="button"
              onClick={toggleIndex}
              style={{
                font: 'inherit',
                fontSize: 11,
                letterSpacing: '0.18em',
                color: INK3,
                background: 'transparent',
                border: 'none',
                cursor: 'pointer',
                writingMode: 'vertical-rl',
              }}
            >
              故事线索引
            </button>
          </>
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="检索故事线…"
                aria-label="检索故事线"
                style={{
                  flex: 1,
                  minWidth: 0,
                  boxSizing: 'border-box',
                  padding: '5px 10px',
                  fontSize: 12,
                  borderRadius: 6,
                  border: `1px solid ${LINE_SOFT}`,
                  background: 'var(--kb-surface, #fff)',
                  color: INK,
                }}
              />
              <button
                type="button"
                onClick={toggleIndex}
                aria-label="收起故事线索引"
                title="收起故事线索引"
                style={{
                  flexShrink: 0,
                  font: 'inherit',
                  fontSize: 13,
                  color: INK2,
                  background: 'transparent',
                  border: `1px solid ${LINE_SOFT}`,
                  borderRadius: 6,
                  width: 24,
                  height: 24,
                  lineHeight: 1,
                  cursor: 'pointer',
                }}
              >
                ‹
              </button>
            </div>
            {cardsLoading && <div style={{ padding: '6px 8px', fontSize: 12, color: INK3 }}>加载故事线…</div>}
            {cardsError && <div style={{ padding: '6px 8px', fontSize: 12, color: 'var(--kb-rose, #b91c1c)' }}>加载失败：{cardsError}</div>}
            <StorylineIndexTree cards={filteredCards} selectedKey={effectiveKey} onSelect={selectLine} />
          </>
        )}
      </aside>

      {/* 右侧：视图切换 + 内容 */}
      <main style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 10 }}>
          {viewBtn('detail', '线详情')}
          {viewBtn('lanes', '泳道分析')}
          <span style={{ marginLeft: 'auto', fontSize: 11, color: INK3 }}>
            {cards.length > 0 ? `${cards.length} 条线 · ${cards.reduce((n, c) => n + c.memberCount, 0)} 份证据` : ''}
          </span>
        </div>

        {view === 'lanes' ? (
          detailLoading && !detail ? (
            <div style={{ fontSize: 13, color: INK3 }}>加载线详情…</div>
          ) : !detail ? (
            <div style={{ fontSize: 13, color: INK3 }}>选择左侧故事线后查看泳道。</div>
          ) : (
            <div style={{ background: 'var(--kb-surface, #fff)', border: `1px solid ${LINE_SOFT}`, borderRadius: 8, padding: '12px 14px' }}>
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 4 }}>
                <LaneDimensionSwitch value={laneBy} onChange={switchLaneBy} />
              </div>
              <StorylineLineLanes label={detail.label} members={shownMembers} laneBy={laneBy} onOpenNode={openNode} />
            </div>
          )
        ) : detailError ? (
          <div role="alert" style={{ fontSize: 13, color: 'var(--kb-rose, #b91c1c)' }}>加载失败：{detailError}</div>
        ) : detailLoading && !detail ? (
          <div style={{ fontSize: 13, color: INK3 }}>加载线详情…</div>
        ) : detail && card ? (
          <div style={{ background: 'var(--kb-surface, #fff)', border: `1px solid ${LINE_SOFT}`, borderRadius: 8, padding: '16px 18px' }}>
            {/* 头部：是什么 */}
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-start' }}>
              <div style={{ minWidth: 0 }}>
                <h2 style={{ margin: 0, fontFamily: 'var(--kb-font-serif, Georgia, serif)', fontSize: 19, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {card.label}
                  <span style={statusChipStyle(card.status)}>{statusLabel(card.status)}</span>
                  {card.signal.tier === 'high' && (
                    <span style={{ fontSize: 10.5, padding: '1px 8px', borderRadius: 999, border: '1px solid var(--kb-accent, #C25E3B)', color: 'var(--kb-accent, #C25E3B)' }}>
                      高信号
                    </span>
                  )}
                  {!card.content.qualified && (
                    <span style={{ fontSize: 10.5, padding: '1px 8px', borderRadius: 999, border: `1px solid ${LINE_SOFT}`, color: INK3 }}>
                      未达标
                    </span>
                  )}
                </h2>
                <div style={{ marginTop: 5, fontSize: 12, color: INK2, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  {card.subjectNames.map((s) => <span key={s}>{s}</span>)}
                  {goalText ? (
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      目标：{goalText}
                      {goalConfirmed ? '' : '（待确认）'}
                    </span>
                  ) : (
                    <span style={{ color: INK3 }}>目标待确认</span>
                  )}
                </div>
              </div>
              <div style={{ marginLeft: 'auto', display: 'flex', gap: 14 }}>
                {[
                  { v: String(card.memberCount), l: '成员证据' },
                  { v: card.signal.score5.toFixed(1), l: '信号分' },
                  { v: card.lastAt ? card.lastAt.slice(0, 10) : '—', l: '最新活跃' },
                ].map((n) => (
                  <div key={n.l} style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 17, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{n.v}</div>
                    <div style={{ fontSize: 10.5, color: INK3 }}>{n.l}</div>
                  </div>
                ))}
              </div>
            </div>

            {/* 二级 tab：脉络 / 分析 / 证据 平行放置，压平长卷（证据折叠升级为 tab） */}
            <div
              role="tablist"
              aria-label="线详情内容分区"
              style={{ borderTop: `1px solid ${LINE_SOFT}`, marginTop: 14, paddingTop: 10, display: 'flex', alignItems: 'center', gap: 6 }}
            >
              {detailTabBtn('spine', '脉络')}
              {detailTabBtn('analysis', '分析')}
              {detailTabBtn('evidence', `证据 ${orderedMembers.length}`)}
              <span style={{ marginLeft: 'auto', fontSize: 11, color: INK3 }}>分析含 AI 综述与主张核查</span>
            </div>
            {detailTab === 'spine' && (
              <section style={{ marginTop: 10 }}>
                {spineDetail && (
                  <CausalSpine
                    detail={spineDetail}
                    edges={unifiedEdges}
                    stages={unifiedStages}
                    richDetail={richDetail}
                    onOpenNode={openNode}
                    onOpenStoryline={selectLine}
                  />
                )}
              </section>
            )}
            {detailTab === 'analysis' && (
              <section style={{ marginTop: 10 }}>
                <StorylineAnalysisPanel
                  richDetail={richDetail}
                  memberCount={card.memberCount}
                  synthesis={synthesis}
                  generating={synthGenerating}
                  generateNote={synthNote}
                  onGenerate={handleGenerateAnalysis}
                />
              </section>
            )}

            {/* 证据：tab 内容（原折叠升级） */}
            {detailTab === 'evidence' && (
              <section style={{ marginTop: 10 }}>
                <div style={{ marginBottom: 8, fontSize: 11, color: INK3 }}>
                  {`${undatedShown > 0 ? `${undatedShown} 份缺日期 · ` : ''}按时间排序，无日期在后${
                    foldedCount > 0 ? ` · 已折叠 ${foldedCount} 条重复或相似问法的成员` : ''
                  }`}
                </div>
                <div style={{ maxHeight: 460, overflowY: 'auto', fontSize: 12.5 }}>
                  {orderedMembers.length === 0 ? (
                    <div style={{ color: INK3 }}>暂无成员节点。</div>
                  ) : (
                    orderedMembers.map((m) => (
                      <div
                        key={`${m.kind}:${m.id}`}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 10,
                          padding: '4px 2px',
                          borderBottom: `1px solid ${LINE_SOFT}`,
                        }}
                      >
                        <span
                          style={{ flexShrink: 0, width: 76, fontVariantNumeric: 'tabular-nums', color: INK3, fontSize: 11 }}
                          title={m.dateFlag === 'future' ? '原日期晚于今天，已按无日期显示' : undefined}
                        >
                          {m.at ? m.at.slice(0, 10) : '无日期'}
                        </span>
                        <a
                          href={`${basePath}/nodes/${encodeURIComponent(m.id)}?kind=${encodeURIComponent(m.kind)}`}
                          style={{ color: INK, textDecoration: 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                          title={m.title}
                        >
                          {m.title}
                        </a>
                        {m.merged && (m.merged.duplicates > 0 || m.merged.similar > 0) ? (
                          <span style={{ flexShrink: 0, fontSize: 10.5, color: INK3 }}>
                            {m.merged.duplicates > 0 ? `折叠 ${m.merged.duplicates} 条重复` : ''}
                            {m.merged.duplicates > 0 && m.merged.similar > 0 ? '、' : ''}
                            {m.merged.similar > 0 ? `${m.merged.similar} 种相似问法` : ''}
                          </span>
                        ) : null}
                        <span style={{ marginLeft: 'auto', flexShrink: 0, fontSize: 10.5, color: INK3 }}>
                          {sourceKindLabel(m.kind, m.signalType)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </section>
            )}

            <div style={{ marginTop: 12, fontSize: 11, color: INK3 }}>
              目标确认、成员增删、信息图等编辑操作在
              {' '}
              <a
                href={`${basePath}/storylines/full/${encodeURIComponent(effectiveKey)}${scopeId ? `?scopeId=${encodeURIComponent(scopeId)}` : ''}`}
                style={{ color: 'var(--kb-indigo, #395B8A)' }}
              >
                完整工作台
              </a>
              。
            </div>
          </div>
        ) : (
          <div style={{ fontSize: 13, color: INK3 }}>{cardsLoading ? '加载故事线…' : '选择左侧故事线查看详情。'}</div>
        )}
      </main>
    </div>
  );
}
