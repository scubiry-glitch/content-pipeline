// webapp/src/apps/knowledge/CausalSpine.tsx
// 「时间线与因果」合并视图：拓扑速读（chain 文字链 / branchy 分层图 / mesh 主链+折叠）
// + 竖脊时间线（阶段分节）+ 行内结构标记（汇入 / 分叉 / 长程）。
// 数据统一走 storylinesModel 的 unifyCausalEdges / unifyStages / classifyCausalTopology。
import { useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { graphHref } from './storylineNavigation';
import { formatPivotCellLabel } from './pivotModel';
import { SOURCE_KINDS } from './sourceKinds';
import { mergeNote } from './storylineMembers';
import { TopoRead, type TopoNode } from './TopoRead';
import {
  classifyCausalTopology,
  sortStorylineMembersByTime,
  type ClassifiedCausalEdge,
  type StorylineDetailData,
  type StorylineMemberItem,
  type UnifiedCausalEdge,
  type UnifiedStage,
} from './storylinesModel';
import type { Detail as RichStorylineDetail } from './storiesApi';

export interface CausalSpineProps {
  /** 管理页省略 mode 时保留原来的合并阅读。 */
  mode?: 'timeline' | 'causal';
  selectedKey?: string | null;
  /** 阅读器按阶段折叠，管理页仍保留完整时间线。 */
  phasePreview?: { limit: number; reveal?: string | null };
  onSelectEvent?: (key: string | null) => void;
  detail: Pick<StorylineDetailData, 'label' | 'members'>;
  edges: UnifiedCausalEdge[];
  stages: UnifiedStage[];
  richDetail?: RichStorylineDetail | null;
  /**
   * 「按时间演进」列表实际显示的成员：重复和相似记录已折叠（tidyStorylineMembers）。
   * 不传时用 detail.members。因果边、阶段仍按 detail.members 解析，指向被折叠成员的归到它的代表成员上。
   */
  displayMembers?: StorylineMemberItem[];
  onOpenNode?: (kind: string, id: string) => void;
  onOpenStoryline?: (lineKey: string) => void;
  onOpenGraph?: () => void;
  onNameStages?: () => void;
  stagesBusy?: boolean;
  stagesNote?: string | null;
  modelStages?: { name: string; summary: string }[] | null;
}

const cardStyle: React.CSSProperties = {
  border: '1px solid var(--kb-line)',
  borderRadius: 10,
  padding: 16,
  background: 'var(--kb-surface)',
};

const KIND_DOT_COLOR: Record<string, string> = {
  document: 'var(--kb-series-2)',
  meeting_question: 'var(--kb-series-1)',
  discussion: 'var(--kb-series-3)',
  meeting_signal: 'var(--kb-rose)',
};

const SHORT_NAME_MAX = 12;
/** 相邻两行之间隔超过 2 个节点即视为长程跳连 */
const LONG_RANGE_GAP = 2;

interface ResolvedRef {
  kind: string | null;
  id: string;
  title: string;
  at: string | null;
  crossLine: boolean;
}

function buildMemberLookup(
  detail: Pick<StorylineDetailData, 'label' | 'members'>,
  richDetail?: RichStorylineDetail | null,
): Map<string, ResolvedRef> {
  const map = new Map<string, ResolvedRef>();
  const put = (m: ResolvedRef, extraKey?: string) => {
    if (m.kind) {
      map.set(JSON.stringify([m.kind, m.id]), m);
      map.set(`${m.kind}:${m.id}`, m);
    }
    if (extraKey) map.set(extraKey, m);
    if (!map.has(m.id)) map.set(m.id, m);
  };
  for (const m of detail.members) {
    put({ kind: m.kind, id: m.id, title: m.title || m.id, at: m.at ?? null, crossLine: false });
  }
  for (const m of richDetail?.members ?? []) {
    put({ kind: m.kind, id: m.id, title: m.title || m.id, at: m.at ?? null, crossLine: false }, m.key);
  }
  return map;
}

function resolveNode(raw: string, lookup: Map<string, ResolvedRef>): ResolvedRef {
  const direct = lookup.get(raw);
  if (direct) return direct;
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      if (
        Array.isArray(parsed) &&
        parsed.length >= 2 &&
        typeof parsed[0] === 'string' &&
        typeof parsed[1] === 'string'
      ) {
        const [kind, id] = parsed;
        const found = lookup.get(`${kind}:${id}`) ?? lookup.get(id);
        if (found) return found;
        return { kind, id, title: id, at: null, crossLine: true };
      }
    } catch {
      // 非法 JSON 元组按裸键处理
    }
  }
  const colonIdx = raw.indexOf(':');
  if (colonIdx > 0) {
    const kind = raw.slice(0, colonIdx);
    const id = raw.slice(colonIdx + 1);
    if (kind === 'document' || kind === 'meeting_question' || kind === 'discussion' || kind === 'meeting_signal') {
      const found = lookup.get(id);
      if (found) return found;
      return { kind, id, title: id, at: null, crossLine: true };
    }
  }
  return { kind: null, id: raw, title: raw, at: null, crossLine: true };
}

function canonId(ref: ResolvedRef): string {
  return ref.kind ? `${ref.kind}:${ref.id}` : ref.id;
}

function shortName(title: string): string {
  const chars = [...title];
  return chars.length > SHORT_NAME_MAX ? `${chars.slice(0, SHORT_NAME_MAX).join('')}…` : title;
}

function monthOf(at: string | null): string | null {
  if (!at) return null;
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 7);
}

function mmdd(at: string | null): string {
  if (!at) return '--';
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return '--';
  return new Date(ms).toISOString().slice(5, 10);
}

function ym(at: string): string {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return at.slice(0, 7);
  return new Date(ms).toISOString().slice(0, 7);
}

function daysLabel(days: number | null): string {
  return days === null ? '' : `+${days}天`;
}

export function CausalSpine({
  mode,
  selectedKey,
  phasePreview,
  onSelectEvent,
  detail,
  edges,
  stages,
  richDetail,
  displayMembers,
  onOpenNode,
  onOpenStoryline,
  onOpenGraph,
  onNameStages,
  stagesBusy = false,
  stagesNote,
  modelStages,
}: CausalSpineProps) {
  const [params] = useSearchParams();
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const [undatedOpen, setUndatedOpen] = useState(!!phasePreview);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [cycleOpen, setCycleOpen] = useState(false);
  const [allEdgesOpen, setAllEdgesOpen] = useState(false);
  const [hoverId, setHoverId] = useState<string | null>(null);

  const lookup = useMemo(() => buildMemberLookup(detail, richDetail), [detail, richDetail]);

  // 边端点先归一成 canonical id，拓扑分析只认这一套键
  const normalized = useMemo(() => {
    const refs = new Map<string, ResolvedRef>();
    const list: UnifiedCausalEdge[] = [];
    for (const e of edges) {
      const from = resolveNode(e.from, lookup);
      const to = resolveNode(e.to, lookup);
      const fid = canonId(from);
      const tid = canonId(to);
      refs.set(fid, from);
      refs.set(tid, to);
      list.push({ ...e, from: fid, to: tid });
    }
    return { edges: list, refs };
  }, [edges, lookup]);

  const topology = useMemo(
    () =>
      classifyCausalTopology(normalized.edges, (id) => normalized.refs.get(id)?.at ?? null),
    [normalized],
  );

  const listMembers = displayMembers ?? detail.members;
  const ordered = useMemo(() => sortStorylineMembersByTime(listMembers), [listMembers]);
  /** 被折叠成员 → 代表成员（都是 kind:id），让指向被折叠成员的边、阶段落到代表成员那一行 */
  const foldedTo = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of listMembers) for (const k of m.merged?.foldedKeys ?? []) map.set(k, `${m.kind}:${m.id}`);
    return map;
  }, [listMembers]);
  const foldedCount = detail.members.length - listMembers.length;
  const dated = useMemo(
    () => ordered.filter((m) => Boolean(m.at) && Number.isFinite(Date.parse(m.at!))),
    [ordered],
  );
  const undated = useMemo(
    () => ordered.filter((m) => !m.at || !Number.isFinite(Date.parse(m.at))),
    [ordered],
  );

  // 行号覆盖全部成员：未记录日期的成员也参与长程跳连与行内标记计算
  const rowIndex = useMemo(() => {
    const map = new Map<string, number>();
    ordered.forEach((m, i) => map.set(`${m.kind}:${m.id}`, i));
    for (const [folded, keeper] of foldedTo) {
      const i = map.get(keeper);
      if (i !== undefined) map.set(folded, i);
    }
    return map;
  }, [ordered, foldedTo]);

  const inEdges = useMemo(() => {
    const map = new Map<string, ClassifiedCausalEdge[]>();
    for (const e of topology.edges) {
      if (!map.has(e.to)) map.set(e.to, []);
      map.get(e.to)!.push(e);
    }
    return map;
  }, [topology.edges]);

  const outEdges = useMemo(() => {
    const map = new Map<string, ClassifiedCausalEdge[]>();
    for (const e of topology.edges) {
      if (!map.has(e.from)) map.set(e.from, []);
      map.get(e.from)!.push(e);
    }
    return map;
  }, [topology.edges]);

  const topoNodes = useMemo<TopoNode[]>(() => {
    const ids = new Set<string>();
    for (const e of topology.edges) {
      ids.add(e.from);
      ids.add(e.to);
    }
    return [...ids].map((id) => {
      const ref = normalized.refs.get(id);
      return {
        id,
        title: ref?.title ?? id,
        at: ref?.at ?? null,
        crossLine: ref?.crossLine ?? true,
        mergeCount: inEdges.get(id)?.length ?? 0,
        branchCount: outEdges.get(id)?.length ?? 0,
      };
    });
  }, [topology.edges, normalized.refs, inEdges, outEdges]);

  const stageOfMember = useMemo(() => {
    const map = new Map<string, number>();
    stages.forEach((s, idx) => {
      for (const raw of s.eventIds) {
        const ref = resolveNode(raw, lookup);
        if (!ref.kind) continue;
        const own = `${ref.kind}:${ref.id}`;
        const key = foldedTo.get(own) ?? own;
        if (!map.has(key)) map.set(key, idx);
      }
    });
    return map;
  }, [stages, lookup, foldedTo]);

  const initialReveal = useRef(phasePreview?.reveal);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const limit = phasePreview?.limit ?? Infinity;
  const rows = useMemo(() => {
    const out: Array<
      | { type: 'month'; month: string }
      | { type: 'stage'; index: number }
      | { type: 'toggle'; index: number; open: boolean; more: number }
      | { type: 'member'; member: StorylineMemberItem; index: number }
    > = [];
    let lastMonth: string | null = null;
    let lastStage = -1;
    const counts = new Map<number, number>();
    let revealStage: number | undefined;
    for (const m of dated) {
      const key = m.kind + ':' + m.id;
      const stage = stageOfMember.get(key) ?? -1;
      const count = (counts.get(stage) ?? 0) + 1;
      counts.set(stage, count);
      if (key === initialReveal.current && count > limit) revealStage = stage;
    }
    const seen = new Map<number, number>();
    dated.forEach((m, index) => {
      const key = m.kind + ':' + m.id;
      const stage = stageOfMember.get(key) ?? -1;
      const size = counts.get(stage)!;
      const count = (seen.get(stage) ?? 0) + 1;
      seen.set(stage, count);
      const open = expanded[stage] ?? (revealStage === stage);
      if (!open && count > limit) return;
      const month = monthOf(m.at ?? null);
      if (month && month !== lastMonth && !(phasePreview && stages.length && stage !== lastStage)) {
        out.push({ type: 'month', month });
      }
      lastMonth = month;
      if (stage >= 0 && stage !== lastStage) {
        out.push({ type: 'stage', index: stage });
        lastStage = stage;
      }
      out.push({ type: 'member', member: m, index: rowIndex.get(key) ?? index });
      if (size > limit && count === (open ? size : limit)) {
        out.push({ type: 'toggle', index: stage, open, more: size - limit });
      }
    });
    return out;
  }, [dated, stageOfMember, rowIndex, expanded, limit, phasePreview, stages.length]);

  const toggle = (index: number, open: boolean, more: number) => (
    <button type="button" className="em-stage-toggle" aria-expanded={open}
      onClick={() => setExpanded(old => ({...old, [index]: !open}))}>
      {open ? '收起至前 ' + limit + ' 条' : '展开其余 ' + more + ' 条'}
    </button>
  );
  const showUndated = expanded[-2] ?? undated.slice(limit).some(m => m.kind + ':' + m.id === initialReveal.current);
  const visibleUndated = showUndated ? undated : undated.slice(0, limit);

  // 时间线里已经以标题行出现的阶段；其余阶段补在列表末尾，免得删掉上方阶段列表后丢信息
  const unanchoredStages = useMemo(() => {
    const shown = new Set(rows.flatMap((r) => (r.type === 'stage' ? [r.index] : [])));
    return stages.map((stage, idx) => ({ stage, idx })).filter(({ idx }) => !shown.has(idx));
  }, [rows, stages]);

  const handoffs = richDetail?.handoffs ?? [];
  // relatedLines 只有共有来源数、没有间隔天数，无法呈现「线A → 线B · +N天」，不渲染
  const handoffTotal = handoffs.length;

  const scrollToRow = (key: string) => {
    rowRefs.current.get(key)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const selectedNode = topoNodes.find(n => (foldedTo.get(n.id) ?? n.id) === selectedKey);
  const selectNode = (id: string) => {
    const key = foldedTo.get(id) ?? id;
    if (!onSelectEvent) return scrollToRow(key);
    if (rowIndex.has(key)) onSelectEvent(key === selectedKey ? null : key);
    else {
      const ref = normalized.refs.get(id);
      if (ref?.kind) onOpenNode?.(ref.kind, ref.id);
    }
  };

  // 因果链需要 ≥2 条带日期的证据；这只影响因果区，不影响时间线本身
  const showGuide = dated.length < 2;
  // 一条带日期的都没有时，未记录日期的成员直接展开，否则时间线会是空的
  const undatedExpanded = undatedOpen || dated.length === 0 ||
    undated.some(m => m.kind + ':' + m.id === selectedKey);

  /** 行内结构标记：汇入 / 长程汇入 / 分叉 / 自身相邻出边 */
  const renderMarks = (key: string, rowIdx: number) => {
    const incoming = inEdges.get(key) ?? [];
    const outgoing = outEdges.get(key) ?? [];
    const marks: React.ReactNode[] = [];

    const isLongRange = (otherId: string) => {
      const other = rowIndex.get(otherId);
      return other === undefined || Math.abs(rowIdx - other) > LONG_RANGE_GAP;
    };

    if (incoming.length > 1) {
      const sources = incoming.slice(0, 2).map((e) => {
        const ref = normalized.refs.get(e.from);
        const d = daysLabel(e.days);
        return `${shortName(ref?.title ?? e.from)}${d ? ` +${e.days}天` : ''}`;
      });
      marks.push(
        <span
          key="merge"
          style={{
            fontSize: 11,
            padding: '1px 7px',
            borderRadius: 999,
            background: 'var(--kb-indigo-soft)',
            color: 'var(--kb-indigo)',
            fontWeight: 500,
          }}
        >
          ◀ {incoming.length} 条汇入（{sources.join(' · ')}
          {incoming.length > 2 ? ' 等' : ''}）
        </span>,
      );
    } else if (incoming.length === 1 && isLongRange(incoming[0].from)) {
      const e = incoming[0];
      const ref = normalized.refs.get(e.from);
      const d = daysLabel(e.days);
      marks.push(
        <span
          key="long"
          style={{
            fontSize: 11,
            padding: '1px 7px',
            borderRadius: 999,
            background: 'var(--kb-indigo-soft)',
            color: 'var(--kb-indigo)',
            fontWeight: 500,
          }}
        >
          ⤶ 长程汇入：{shortName(ref?.title ?? e.from)}
          {d ? ` ${d}` : ''}
        </span>,
      );
    }

    if (outgoing.length > 1) {
      const targets = outgoing.slice(0, 2).map((e) => {
        const ref = normalized.refs.get(e.to);
        const d = daysLabel(e.days);
        return `${shortName(ref?.title ?? e.to)}${d ? ` +${e.days}天` : ''}`;
      });
      marks.push(
        <span
          key="branch"
          style={{
            fontSize: 11,
            padding: '1px 7px',
            borderRadius: 999,
            background: 'var(--kb-sage-soft)',
            color: 'var(--kb-sage)',
            fontWeight: 500,
          }}
        >
          ↗ 分出：{targets.join(' · ')}
          {outgoing.length > 2 ? ' 等' : ''}
        </span>,
      );
    } else if (outgoing.length === 1 && !isLongRange(outgoing[0].to)) {
      const e = outgoing[0];
      const d = daysLabel(e.days);
      if (d || e.relLabel) {
        marks.push(
          <span
            key="out"
            style={{
              fontSize: 11,
              padding: '1px 7px',
              borderRadius: 999,
              background: 'var(--kb-accent-soft)',
              color: 'var(--kb-accent)',
              fontWeight: 500,
              whiteSpace: 'nowrap',
            }}
          >
            → {d}
            {d && e.relLabel ? ' ' : ''}
            {e.relLabel ?? ''}
          </span>,
        );
      }
    }

    if (marks.length === 0) return null;
    return <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{marks}</div>;
  };

  // 阶段卡片：只用于没有落在「按时间演进」里的阶段（成员都没日期、都是跨线等），其余阶段以标题行出现在时间线里
  const renderStageCard = (stage: (typeof stages)[number], idx: number) => {
    const model = modelStages?.[idx];
    const name = model?.name ?? stage.name;
    const summary = model?.summary ?? stage.summary;
    return (
      <li
        key={`stage-${idx}-${stage.at ?? ''}`}
        style={{
          borderLeft: '3px solid var(--kb-accent)',
          paddingLeft: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--kb-ink)' }}>
            {name || `第 ${idx + 1} 阶段`}
          </span>
          <span style={{ fontSize: 12, color: 'var(--kb-ink-3)' }}>
            第 {idx + 1} 阶段 · {stage.at ? ym(stage.at) : '日期未记录'}
          </span>
        </div>
        {summary && (
          <div style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--kb-ink-2)' }}>{summary}</div>
        )}
        {stage.eventIds.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {stage.eventIds.map((raw) => {
              const ref = resolveNode(raw, lookup);
              const cross = ref.crossLine;
              const chip: React.CSSProperties = {
                fontSize: 12,
                padding: '2px 9px',
                borderRadius: 999,
                border: '1px solid var(--kb-line)',
                background: 'var(--kb-surface-2)',
                color: cross ? 'var(--kb-ink-3)' : 'var(--kb-ink)',
                cursor: onOpenNode && ref.kind ? 'pointer' : 'default',
                textAlign: 'left',
              };
              const label = `${shortName(ref.title)}${cross ? ' · 跨线' : ''}`;
              return onOpenNode && ref.kind ? (
                <button key={raw} type="button" onClick={() => onOpenNode(ref.kind!, ref.id)} style={chip}>
                  {label}
                </button>
              ) : (
                <span key={raw} style={chip}>
                  {label}
                </span>
              );
            })}
          </div>
        )}
      </li>
    );
  };

  const renderMemberRow = (m: StorylineMemberItem, rowIdx: number, isLast: boolean) => {
    const key = `${m.kind}:${m.id}`;
    const dot = KIND_DOT_COLOR[m.kind] ?? 'var(--kb-accent)';
    const hovered = hoverId === key || selectedKey === key;
    return (
      <li
        key={key}
        ref={(el) => {
          if (el) rowRefs.current.set(key, el);
          else rowRefs.current.delete(key);
        }}
        className="kb-spine-row"
        onMouseEnter={() => setHoverId(key)}
        onMouseLeave={() => setHoverId(null)}
        style={{ display: 'grid', gridTemplateColumns: '38px 24px 1fr', gap: '0 8px', alignItems: 'stretch' }}
      >
        <time
          style={{
            fontSize: 11,
            fontVariantNumeric: 'tabular-nums',
            color: 'var(--kb-ink-3)',
            paddingTop: 10,
            textAlign: 'right',
            whiteSpace: 'nowrap',
          }}
        >
          {mmdd(m.at ?? null)}
        </time>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          {onSelectEvent ? (
            <button type="button" className="kb-spine-dot" style={{ color: dot }}
              aria-label={'选中事件 ' + (m.title || m.id)} aria-pressed={selectedKey === key}
              title={formatPivotCellLabel('nodeType', m.kind) + ' · 选中后可切换视图查看'}
              onClick={() => onSelectEvent(selectedKey === key ? null : key)} />
          ) : (
            <span
              title={formatPivotCellLabel('nodeType', m.kind)}
              style={{
                width: 11,
                height: 11,
                borderRadius: '50%',
                background: dot,
                border: '2px solid var(--kb-surface)',
                boxShadow: '0 0 0 2px var(--kb-line)',
                marginTop: 13,
                flexShrink: 0,
              }}
            />
          )}
          {!isLast && (
            <span
              aria-hidden="true"
              style={{ width: 2, flex: 1, minHeight: 20, background: 'var(--kb-line)', marginTop: 4 }}
            />
          )}
        </div>
        <div
          style={{
            marginBottom: isLast ? 0 : 12,
            padding: '9px 12px',
            borderRadius: 8,
            background: hovered ? 'var(--kb-accent-soft)' : 'var(--kb-surface-2)',
            border: `1px solid ${hovered ? 'var(--kb-accent)' : 'var(--kb-line-soft)'}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            minWidth: 0,
            transition: 'background 120ms ease, border-color 120ms ease',
          }}
        >
          {onOpenNode ? (
            <button
              type="button"
              onClick={() => onOpenNode(m.kind, m.id)}
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                color: 'var(--kb-ink)',
                cursor: 'pointer',
                fontWeight: 600,
                fontSize: 13.5,
                lineHeight: 1.45,
                textAlign: 'left',
                overflowWrap: 'anywhere',
              }}
            >
              {m.title || m.id}
            </button>
          ) : (
            <span
              style={{
                fontWeight: 600,
                fontSize: 13.5,
                lineHeight: 1.45,
                color: 'var(--kb-ink)',
                overflowWrap: 'anywhere',
              }}
            >
              {m.title || m.id}
            </span>
          )}
          {mergeNote(m) ? (
            <span style={{ fontSize: 11, color: 'var(--kb-ink-3)' }} title={(m.merged?.variants ?? []).join('\n') || undefined}>
              {mergeNote(m)}
            </span>
          ) : null}
          {renderMarks(key, rowIdx)}
        </div>
      </li>
    );
  };

  const hasTopology = topology.edges.length > 0;
  const mainPathEdges = useMemo(() => {
    const onMain = new Set<string>();
    for (let i = 0; i + 1 < topology.mainPath.length; i += 1) {
      onMain.add(`${topology.mainPath[i]} ${topology.mainPath[i + 1]}`);
    }
    return topology.edges.filter((e) => onMain.has(`${e.from} ${e.to}`));
  }, [topology]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {mode === 'causal' && hasTopology && topology.edges.every(e => e.confidence === 'temporal') && (
        <small style={{ color: 'var(--kb-ink-2)' }}>连线仅根据时间先后推断，因果关系仍需原文验证。</small>
      )}
      {/* 1. 因果拓扑速读：按拓扑档位三选一 */}
      {mode !== 'timeline' && hasTopology && topology.kind === 'chain' && (
        <section style={cardStyle} aria-label="因果链速读">
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3)', marginBottom: 8 }}>因果链速读</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12.5 }}>
            {topology.mainPath.map((id, i) => {
              const ref = normalized.refs.get(id);
              const next = mainPathEdges[i];
              return (
                <span key={id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  {i > 0 && <span style={{ color: 'var(--kb-accent)', fontWeight: 600 }}>→</span>}
                  {i > 0 && next?.days !== null && next?.days !== undefined && (
                    <span style={{ fontSize: 11, color: 'var(--kb-ink-3)' }}>+{next.days}天</span>
                  )}
                  <button
                    type="button"
                    onClick={() => selectNode(id)}
                    aria-pressed={onSelectEvent ? selectedNode?.id === id : undefined}
                    onMouseEnter={() => setHoverId(id)}
                    onMouseLeave={() => setHoverId(null)}
                    title={ref?.title ?? id}
                    style={{
                      background: selectedNode?.id === id ? 'var(--kb-accent-soft)' : 'none',
                      border: 'none',
                      padding: 0,
                      cursor: 'pointer',
                      color: 'var(--kb-ink)',
                      fontWeight: 600,
                      fontSize: 12.5,
                    }}
                  >
                    {shortName(ref?.title ?? id)}
                    <span style={{ color: 'var(--kb-ink-3)', fontWeight: 400 }}>
                      ({mmdd(ref?.at ?? null)})
                    </span>
                  </button>
                </span>
              );
            })}
          </div>
        </section>
      )}

      {mode !== 'timeline' && hasTopology && topology.kind !== 'chain' && (
        <section style={cardStyle} aria-label="因果拓扑速读">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
              marginBottom: 10,
            }}
          >
            <span style={{ fontSize: 12, color: 'var(--kb-ink-3)' }}>因果拓扑速读</span>
            <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <span style={statChipStyle}>{topology.edges.length} 条边</span>
              <span style={statChipStyle}>{topology.mergeCount} 处汇入</span>
              <span style={statChipStyle}>{topology.branchCount} 处分叉</span>
              <span style={statChipStyle}>主链 {topology.mainPath.length} 节点</span>
            </span>
          </div>

          <TopoRead
            topology={topology}
            nodes={topoNodes}
            hoverId={hoverId ?? selectedNode?.id}
            selectedId={selectedNode?.id}
            onSelect={onSelectEvent ? selectNode : undefined}
            onHover={setHoverId}
            onOpenGraph={onOpenGraph}
            edgesOverride={topology.kind === 'mesh' && !allEdgesOpen ? mainPathEdges : undefined}
          />

          {topology.kind === 'mesh' && topology.edges.length > mainPathEdges.length && (
            <button
              type="button"
              aria-expanded={allEdgesOpen}
              onClick={() => setAllEdgesOpen((v) => !v)}
              style={{
                marginTop: 10,
                background: 'none',
                border: 'none',
                padding: 0,
                cursor: 'pointer',
                fontSize: 12,
                color: 'var(--kb-accent)',
              }}
            >
              {allEdgesOpen ? '收起次级边 ▴' : `显示全部 ${topology.edges.length} 条边 ▾`}
            </button>
          )}
        </section>
      )}

      {/* 待复核因果边：环 / 时序违例 */}
      {mode !== 'timeline' && topology.cycleEdges.length > 0 && (
        <section style={cardStyle} aria-label="待复核因果边">
          <button
            type="button"
            aria-expanded={cycleOpen}
            onClick={() => setCycleOpen((v) => !v)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              background: 'none',
              border: 'none',
              padding: 0,
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: 600,
              color: 'var(--kb-ink)',
            }}
          >
            待复核因果边
            <span style={{ ...statChipStyle, background: 'var(--kb-amber-soft)', color: 'var(--kb-amber)' }}>
              {topology.cycleEdges.length}
            </span>
          </button>
          {cycleOpen && (
            <ul style={{ listStyle: 'none', margin: '10px 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5 }}>
              {topology.cycleEdges.map((e, i) => {
                const from = normalized.refs.get(e.from);
                const to = normalized.refs.get(e.to);
                return (
                  <li key={`${e.from}-${e.to}-${i}`} style={{ color: 'var(--kb-ink-2)' }}>
                    {shortName(from?.title ?? e.from)} → {shortName(to?.title ?? e.to)}
                    {e.relLabel ? ` · ${e.relLabel}` : ''}
                    {e.days !== null ? ` · +${e.days}天` : ''}
                    <span style={{ color: 'var(--kb-amber)' }}>（时序矛盾）</span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* 因果区空态：只占因果位，不吃掉时间线 */}
      {mode !== 'timeline' && !hasTopology && (showGuide || mode === 'causal') && (
        <section style={cardStyle} aria-label="因果链速读">
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3)', marginBottom: 6 }}>因果链速读</div>
          <div style={{ color: 'var(--kb-ink-3)', fontSize: 13 }}>
            {showGuide ? '需要 ≥2 条带日期的证据才能推断因果链。' : '暂无可展示的因果关系，可切换到时间线查看事件。'}
          </div>
        </section>
      )}

      {mode === 'causal' && hasTopology && selectedKey && !selectedNode && (
        <small role="status">选中事件尚未关联到图中的节点。</small>
      )}
      {/* 2. 脊线 */}
      {mode !== 'causal' && <section style={cardStyle} aria-label="时间线与因果">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
            marginBottom: 14,
          }}
        >
          <h2 style={{ fontSize: 15, margin: 0 }}>
            按时间演进（{ordered.length} 条
            {stages.length > 0 ? ` · ${stages.length} 个阶段` : ''}
            {foldedCount > 0 ? `，已折叠 ${foldedCount} 条重复或相似` : ''}）
          </h2>
          {onNameStages && stages.length > 0 && (
            <button
              type="button"
              disabled={stagesBusy}
              onClick={onNameStages}
              style={{
                padding: '4px 10px',
                fontSize: 12,
                fontWeight: 600,
                border: '1px solid var(--kb-accent)',
                background: 'var(--kb-accent-soft)',
                color: 'var(--kb-accent)',
                cursor: stagesBusy ? 'default' : 'pointer',
              }}
            >
              {stagesBusy ? '命名中…' : '✎ 阶段命名'}
            </button>
          )}
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 11, color: 'var(--kb-ink-3)' }}>
            {SOURCE_KINDS.map((k) => (
              <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: KIND_DOT_COLOR[k], display: 'inline-block' }} />
                {formatPivotCellLabel('nodeType', k)}
              </span>
            ))}
          </div>
        </div>

        {stagesNote && (
          <div role="status" style={{ fontSize: 12.5, color: 'var(--kb-ink-3)', marginBottom: 10 }}>
            {stagesNote}
          </div>
        )}
        {ordered.length === 0 ? (
          <div style={{ color: 'var(--kb-ink-3)', fontSize: 13 }}>暂无成员时间记录。</div>
        ) : dated.length === 0 ? (
          <div style={{ color: 'var(--kb-ink-3)', fontSize: 13 }}>
            这些成员未记录日期，无法按时间排序，按原顺序列出。
          </div>
        ) : (
          <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' }}>
            {rows.map((row, idx) => {
              if (row.type === 'toggle') {
                return <li key={'toggle-' + row.index}>{toggle(row.index, row.open, row.more)}</li>;
              }
              if (row.type === 'month') {
                return (
                  <li
                    key={`month-${row.month}`}
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: 'var(--kb-ink-3)',
                      padding: '6px 0 8px',
                      letterSpacing: 0.4,
                    }}
                  >
                    {row.month}
                  </li>
                );
              }
              if (row.type === 'stage') {
                const stage = stages[row.index];
                const model = modelStages?.[row.index];
                const name = model?.name ?? stage.name;
                const summary = model?.summary ?? stage.summary;
                return (
                  <li
                    key={`stage-${row.index}`}
                    data-stage={row.index + 1}
                    style={{
                      margin: '4px 0 10px',
                      padding: '6px 10px',
                      borderRadius: 6,
                      background: 'var(--kb-accent-soft)',
                      borderLeft: '3px solid var(--kb-accent)',
                    }}
                  >
                    <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--kb-ink)' }}>
                      第 {row.index + 1} 阶段 · {name || '未命名'}　
                      {!phasePreview && <span style={{ fontWeight: 400, color: 'var(--kb-ink-3)' }}>{ym(stage.at)}</span>}
                    </div>
                    {summary && (
                      <div style={{ fontSize: 12, color: 'var(--kb-ink-3)', marginTop: 2, lineHeight: 1.5 }}>
                        {summary}
                      </div>
                    )}
                  </li>
                );
              }
              const isLast = idx === rows.length - 1;
              return renderMemberRow(row.member, row.index, isLast);
            })}
          </ol>
        )}

        {undated.length > 0 && (
          <div style={{ marginTop: dated.length > 0 ? 12 : 10 }}>
            <button
              type="button"
              aria-expanded={undatedExpanded}
              onClick={() => setUndatedOpen((v) => !v)}
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                cursor: 'pointer',
                fontSize: 12.5,
                color: 'var(--kb-ink-3)',
              }}
            >
              {undatedExpanded ? '▾' : '▸'} {undated.length} 条未记录日期的素材
            </button>
            {undatedExpanded && (
              <ol style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'flex', flexDirection: 'column' }}>
                {visibleUndated.map((m, i) =>
                  renderMemberRow(
                    m,
                    rowIndex.get(`${m.kind}:${m.id}`) ?? i,
                    i === visibleUndated.length - 1,
                  ),
                )}
                {undated.length > limit && <li>{toggle(-2, showUndated, undated.length - limit)}</li>}
              </ol>
            )}
          </div>
        )}

        {unanchoredStages.length > 0 && (
          <div style={{ marginTop: 14 }} aria-label="未落在时间线上的阶段">
            <div style={{ fontSize: 12, color: 'var(--kb-ink-3)', marginBottom: 8 }}>
              {rows.some((r) => r.type === 'stage')
                ? `另有 ${unanchoredStages.length} 个阶段的成员没有日期或在别的线上，单独列出：`
                : `${unanchoredStages.length} 个阶段：`}
            </div>
            <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {unanchoredStages.map(({ stage, idx }) => renderStageCard(stage, idx))}
            </ol>
          </div>
        )}
      </section>}

      {/* 3. 跨线交接：默认收起，只留计数 chip */}
      {handoffTotal > 0 && (
        <section style={cardStyle} aria-label="跨线交接">
          <button
            type="button"
            aria-expanded={handoffOpen}
            onClick={() => setHandoffOpen((v) => !v)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              background: 'none',
              border: 'none',
              padding: 0,
              cursor: 'pointer',
              fontSize: 15,
              fontWeight: 600,
              color: 'var(--kb-ink)',
            }}
          >
            跨线交接
            <span style={statChipStyle}>{handoffTotal}</span>
          </button>
          {handoffOpen && (
            <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
              {handoffs.map((h, i) => (
                <div key={`handoff-${i}`} style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => onOpenStoryline?.(h.from)}
                    style={{ background: 'none', border: 'none', padding: 0, color: 'var(--kb-accent)', cursor: 'pointer' }}
                  >
                    {h.fromLabel}
                  </button>
                  <span style={{ color: 'var(--kb-ink-3)' }}>→</span>
                  <button
                    type="button"
                    onClick={() => onOpenStoryline?.(h.to)}
                    style={{ background: 'none', border: 'none', padding: 0, color: 'var(--kb-accent)', cursor: 'pointer' }}
                  >
                    {h.toLabel}
                  </button>
                  <span style={{ fontSize: 12, color: 'var(--kb-ink-3)' }}>· +{h.gapDays}天</span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {mode !== 'timeline' && <Link
        to={graphHref('index', params.get('scopeId'))}
        style={{ alignSelf: 'flex-start', fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', textDecoration: 'none' }}
      >
        在图谱树中查看完整网络 ›
      </Link>}
    </div>
  );
}

const statChipStyle: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  padding: '1px 8px',
  borderRadius: 999,
  background: 'var(--kb-surface-2)',
  color: 'var(--kb-ink-2)',
};
