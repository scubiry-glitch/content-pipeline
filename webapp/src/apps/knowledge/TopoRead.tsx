// webapp/src/apps/knowledge/TopoRead.tsx
// 因果拓扑速读：纯 SVG 分层小图，不引第三方图库。
// chain 档不画图（由调用方渲染文字链），这里只服务 branchy / mesh。
// 视觉只用 knowledge-studio.css 的 --kb-* token，节点 pill 对齐图谱树的胶囊风格。
import { useEffect, useMemo, useRef } from 'react';
import type { CausalTopology, ClassifiedCausalEdge } from './storylinesModel';

export interface TopoNode {
  id: string;
  title: string;
  at: string | null;
  /** 跨线节点：不在本线成员里，标灰 + 「跨线」 */
  crossLine?: boolean;
  mergeCount: number;
  branchCount: number;
}

export interface TopoReadProps {
  topology: CausalTopology;
  nodes: readonly TopoNode[];
  /** 与脊线共享的 hover key（节点 id）；null 表示未悬停 */
  hoverId?: string | null;
  onHover?: (id: string | null) => void;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  onOpenGraph?: () => void;
  /** mesh 档只画主链时由调用方传入子集 */
  edgesOverride?: readonly ClassifiedCausalEdge[];
}

const NODE_W = 136;
const NODE_H = 40;
const COL_GAP = 52;
const ROW_GAP = 12;
const PAD = 14;
const SHORT_NAME_MAX = 12;

const MAIN_STROKE = 'var(--kb-accent)';
const MINOR_STROKE = 'var(--kb-ink-4)';

function shortName(title: string): string {
  const chars = [...title];
  return chars.length > SHORT_NAME_MAX ? `${chars.slice(0, SHORT_NAME_MAX).join('')}…` : title;
}

function mmdd(at: string | null): string {
  if (!at) return '--';
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return '--';
  return new Date(t).toISOString().slice(5, 10);
}

function sortKey(at: string | null): number {
  if (!at) return Number.POSITIVE_INFINITY;
  const t = Date.parse(at);
  return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY;
}

export function TopoRead({
  topology,
  nodes,
  hoverId,
  onHover,
  selectedId,
  onSelect,
  onOpenGraph,
  edgesOverride,
}: TopoReadProps) {
  const edges = edgesOverride ?? topology.edges;

  const layout = useMemo(() => {
    const layers = new Map<number, TopoNode[]>();
    for (const n of nodes) {
      const layer = topology.layerOf[n.id] ?? 0;
      if (!layers.has(layer)) layers.set(layer, []);
      layers.get(layer)!.push(n);
    }
    const layerKeys = [...layers.keys()].sort((a, b) => a - b);
    for (const k of layerKeys) {
      layers.get(k)!.sort((a, b) => sortKey(a.at) - sortKey(b.at) || a.title.localeCompare(b.title, 'zh'));
    }
    const maxRows = Math.max(1, ...layerKeys.map((k) => layers.get(k)!.length));
    const width = PAD * 2 + layerKeys.length * NODE_W + Math.max(0, layerKeys.length - 1) * COL_GAP;
    const height = PAD * 2 + maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP;
    const pos = new Map<string, { x: number; y: number; w: number; h: number }>();
    layerKeys.forEach((k, col) => {
      const colNodes = layers.get(k)!;
      const colHeight = colNodes.length * NODE_H + Math.max(0, colNodes.length - 1) * ROW_GAP;
      const offsetY = (height - PAD * 2 - colHeight) / 2 + PAD;
      colNodes.forEach((n, row) => {
        pos.set(n.id, {
          x: PAD + col * (NODE_W + COL_GAP),
          y: offsetY + row * (NODE_H + ROW_GAP),
          w: NODE_W,
          h: NODE_H,
        });
      });
    });
    return { pos, width, height };
  }, [nodes, topology.layerOf]);

  // 大图按原比例滚动，切换视图时将选中节点带入图内可见区域。
  const viewport = useRef<HTMLDivElement>(null);
  const point = selectedId ? layout.pos.get(selectedId) : undefined;
  useEffect(() => {
    const el = viewport.current;
    if (!point || !el) return;
    if (point.x < el.scrollLeft || point.x + point.w > el.scrollLeft + el.clientWidth)
      el.scrollLeft = point.x - (el.clientWidth - point.w) / 2;
    if (point.y < el.scrollTop || point.y + point.h > el.scrollTop + el.clientHeight)
      el.scrollTop = point.y - (el.clientHeight - point.h) / 2;
  }, [point?.x, point?.y, selectedId]);

  const connected = useMemo(() => {
    if (!hoverId) return new Set<string>();
    const set = new Set<string>();
    for (const e of edges) {
      if (e.from === hoverId) set.add(e.to);
      if (e.to === hoverId) set.add(e.from);
    }
    return set;
  }, [edges, hoverId]);

  const dimmed = (id: string) => Boolean(hoverId) && id !== hoverId && !connected.has(id);

  return (
    <div>
      <div ref={viewport} style={{ overflow: 'auto', maxHeight: onSelect ? '65vh' : undefined }}>
        <svg
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          role={onSelect ? 'group' : 'img'}
          aria-label="因果拓扑速读"
          style={{ display: 'block', maxWidth: onSelect ? 'none' : '100%' }}
        >
          <defs>
            <marker id="topo-arrow-main" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" style={{ fill: MAIN_STROKE }} />
            </marker>
            <marker id="topo-arrow-minor" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" style={{ fill: MINOR_STROKE }} />
            </marker>
          </defs>

          {edges.map((e, i) => {
            const a = layout.pos.get(e.from);
            const b = layout.pos.get(e.to);
            if (!a || !b) return null;
            const x1 = a.x + a.w;
            const y1 = a.y + a.h / 2;
            const x2 = b.x;
            const y2 = b.y + b.h / 2;
            const midX = (x1 + x2) / 2;
            const path = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
            const active = hoverId === e.from || hoverId === e.to;
            const faded = Boolean(hoverId) && !active;
            return (
              <g key={`${e.from}-${e.to}-${i}`} opacity={faded ? 0.25 : 1}>
                <path
                  d={path}
                  fill="none"
                  style={{
                    stroke: e.isMainPath ? MAIN_STROKE : MINOR_STROKE,
                    strokeWidth: e.isMainPath ? 1.8 : 1.2,
                    strokeDasharray: e.isMainPath ? undefined : '4 3',
                  }}
                  markerEnd={e.isMainPath ? 'url(#topo-arrow-main)' : 'url(#topo-arrow-minor)'}
                />
                {e.days !== null && (
                  <text
                    x={midX}
                    y={(y1 + y2) / 2 - 5}
                    textAnchor="middle"
                    fontSize={11}
                    style={{ fill: 'var(--kb-ink-3)' }}
                  >
                    +{e.days}天
                  </text>
                )}
              </g>
            );
          })}

          {nodes.map((n) => {
            const p = layout.pos.get(n.id);
            if (!p) return null;
            const active = hoverId === n.id;
            return (
              <g
                key={n.id}
                className="kb-topo-node"
                role={onSelect ? 'button' : undefined}
                tabIndex={onSelect ? 0 : undefined}
                aria-label={n.title}
                aria-pressed={onSelect ? selectedId === n.id : undefined}
                onClick={onSelect && (() => onSelect(n.id))}
                onKeyDown={onSelect && (e => {
                  if (e.key !== 'Enter' && e.key !== ' ') return;
                  e.preventDefault();
                  onSelect(n.id);
                })}
                opacity={dimmed(n.id) ? 0.3 : 1}
                onMouseEnter={() => onHover?.(n.id)}
                onMouseLeave={() => onHover?.(null)}
                style={{ cursor: onHover ? 'pointer' : 'default' }}
              >
                <rect
                  x={p.x}
                  y={p.y}
                  width={p.w}
                  height={p.h}
                  rx={p.h / 2}
                  style={{
                    fill: n.crossLine ? 'var(--kb-surface-2)' : 'var(--kb-surface)',
                    stroke: active ? MAIN_STROKE : 'var(--kb-line)',
                    strokeWidth: active ? 2 : 1,
                  }}
                />
                <text
                  x={p.x + 14}
                  y={p.y + 17}
                  fontSize={12}
                  fontWeight={600}
                  style={{ fill: n.crossLine ? 'var(--kb-ink-3)' : 'var(--kb-ink)' }}
                >
                  {shortName(n.title)}
                </text>
                <text x={p.x + 14} y={p.y + 31} fontSize={11} style={{ fill: 'var(--kb-ink-3)' }}>
                  {mmdd(n.at)}
                  {n.crossLine ? ' · 跨线' : ''}
                </text>
                {n.mergeCount > 1 && (
                  <text x={p.x + 2} y={p.y - 3} fontSize={11} style={{ fill: 'var(--kb-indigo)' }}>
                    ◀
                  </text>
                )}
                {n.branchCount > 1 && (
                  <text
                    x={p.x + p.w - 10}
                    y={p.y - 3}
                    fontSize={11}
                    style={{ fill: 'var(--kb-sage)' }}
                  >
                    ↗
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
          marginTop: 8,
          fontSize: 11,
          color: 'var(--kb-ink-3)',
        }}
      >
        <span style={{ display: 'inline-flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 16, borderTop: `2px solid ${MAIN_STROKE}`, display: 'inline-block' }} />
            主链（最长路径）
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ width: 16, borderTop: `1.5px dashed ${MINOR_STROKE}`, display: 'inline-block' }} />
            次级长程边
          </span>
          <span style={{ color: 'var(--kb-indigo)' }}>◀ 汇入</span>
          <span style={{ color: 'var(--kb-sage)' }}>↗ 分叉</span>
        </span>
        {onOpenGraph && (
          <button
            type="button"
            onClick={onOpenGraph}
            style={{
              background: 'none',
              border: 'none',
              padding: 0,
              cursor: 'pointer',
              fontSize: 11,
              color: 'var(--kb-accent)',
            }}
          >
            在图谱树中查看完整网络 ›
          </button>
        )}
      </div>
    </div>
  );
}
