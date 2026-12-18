import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { category, day, relation, transcript } from './EvolutionRelations';
import { layoutDots, wirePath, type Panorama } from './evolutionDotLayout';
import type { MapPoint } from './evolutionPanorama';
import type { Evolution, StoryNode } from './storiesApi';
import './evolution-dots.css';

type Props = {
  map: Panorama;
  phases: Evolution['phases'];
  phase: boolean;
  center: StoryNode;
  zoom: number;
  open: (n: StoryNode) => void;
  openPhase: (n: StoryNode) => void;
};

const label = (n: MapPoint) => n.event?.title ?? (n.report && relation(n.report) + ' · 原话 #' + n.report.turn) ?? '';
const short = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

export function EvolutionDots({ map, phases, phase, center, zoom, open, openPhase }: Props) {
  const marker = useId().replace(/:/g, '');
  const box = useRef<HTMLDivElement>(null);
  const [width, resize] = useState(680);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => resize(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const graph = useMemo(() => layoutDots(map, phase, zoom, width), [map, phase, zoom, width]);
  const [hover, setHover] = useState<MapPoint>();
  const selected = map.nodes.find((n) => n.key === center.key);
  const active = hover ?? selected;
  const near = new Set<MapPoint>();
  for (const e of map.edges)
    if (e.from === active || e.to === active) {
      near.add(e.from);
      near.add(e.to);
    }
  const spine = map.columns.filter((c) => c.point.event);
  const main = new Set(spine.map((c) => c.point));
  const detailed = phase || zoom > 100;
  return (
    <>
      {!phase && spine.length > 1 && (
        <div className="ed-spine" aria-label={spine.some((c) => c.next?.main) ? '跨会主链' : '重点关系'}>
          {spine.map(({ point }, i) => (
            <button key={point.key} type="button" onClick={() => open(point.event!)} title={label(point)}>
              <small>
                {i > 0 && '→ '}
                {day(point.event?.at)}
              </small>
              <strong>{label(point)}</strong>
            </button>
          ))}
        </div>
      )}
      <div className="ed-frame" ref={box}>
        <svg
          className="ep-dot-map"
          width={graph.width}
          height={graph.height}
          role="group"
          aria-label={phase ? '阶段关系图' : '全部阶段关系图'}
          onMouseLeave={() => setHover(undefined)}
        >
          <defs>
            {['normal', 'gold'].map((kind) => (
              <marker
                key={kind}
                id={marker + kind}
                viewBox="0 0 6 6"
                refX={5}
                refY={3}
                markerWidth={5}
                markerHeight={5}
                markerUnits="userSpaceOnUse"
                orient="auto"
              >
                <path d="M0 0L6 3L0 6Z" fill={kind === 'gold' ? 'var(--kb-accent)' : 'var(--kb-ink-3)'} />
              </marker>
            ))}
          </defs>
          {graph.bands.map((b) => {
            const p = phases[b.index];
            const lead = map.nodes.find((n) => n.key === p?.lead)?.event;
            const name = p?.start ? String(b.index + 1).padStart(2, '0') : '待补';
            const go = () => lead && openPhase(lead);
            return (
              <g key={b.index}>
                <rect className="ed-band" x={b.left + 2} y={0} width={b.width - 4} height={graph.height} rx={7} />
                <g
                  {...(!phase && lead
                    ? {
                        role: 'button',
                        tabIndex: 0,
                        'aria-label': p?.start ? '聚焦阶段 ' + name : '聚焦日期待补',
                        onClick: go,
                        onKeyDown: (e: React.KeyboardEvent) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            go();
                          }
                        },
                      }
                    : {})}
                >
                  <title>{p?.name}</title>
                  <rect x={b.left + 2} y={0} width={b.width - 4} height={28} fill="transparent" />
                  <text x={b.left + b.width / 2} y={18} className="ed-head" textAnchor="middle">
                    {name} · {phase && !lead ? '引用' : p?.ids.length}
                  </text>
                </g>
              </g>
            );
          })}
          {map.edges.map((e, i) => {
            const lit = e.from === active || e.to === active;
            const gold = lit || e.main;
            return (
              <path
                key={i}
                data-edge={i}
                data-main={e.main}
                className={'ed-edge' + (e.main ? ' main' : '') + (lit ? ' lit' : near.size ? ' muted' : '')}
                markerEnd={'url(#' + marker + (gold ? 'gold' : 'normal') + ')'}
                d={wirePath(graph.dots.get(e.from)!, graph.dots.get(e.to)!)}
              >
                <title>
                  {relation(e.link)} · 原话 #{e.link.turn}
                </title>
              </path>
            );
          })}
          {graph.captions.map((c) => (
            <text
              key={c.point.key}
              className={'ed-caption' + (main.has(c.point) ? ' main' : '')}
              data-caption={c.point.key}
              textAnchor="middle"
              x={c.x}
              y={c.y}
              onClick={() => open(c.point.event!)}
            >
              <title>{label(c.point)}</title>
              {short(label(c.point), Math.floor(c.width / 12))}
            </text>
          ))}
          {[...graph.dots.values()].map(({ point: n, x, y }) => {
            const lit = n === active;
            const title = label(n);
            const type = n.report ? 'report' : (n.event?.signalType ?? 'other');
            const mark = (
              <>
                <title>{title}</title>
                <circle r={detailed ? 12 : 9} fill="transparent" />
                {lit && <circle r={detailed ? 10 : 8} className="ed-ring" />}
                <circle className="ed-dot" r={main.has(n) || lit ? 5.8 : detailed ? 5 : 4} />
              </>
            );
            const attributes = {
              className:
                'ed-node ' +
                type +
                (n.external ? ' outer' : '') +
                (main.has(n) ? ' main' : '') +
                (lit || near.has(n) ? ' lit' : near.size ? ' muted' : ''),
              transform: 'translate(' + x + ' ' + y + ')',
              onMouseEnter: () => setHover(n),
              onMouseLeave: () => setHover(undefined),
              onFocus: () => setHover(n),
              onBlur: () => setHover(undefined),
            };
            return n.event ? (
              <g
                key={n.key}
                {...attributes}
                data-point={n.key}
                data-external={n.external}
                aria-pressed={n === selected}
                aria-label={'查看局部 ' + title}
                role="button"
                tabIndex={0}
                onClick={() => open(n.event!)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    open(n.event!);
                  }
                }}
              >
                {mark}
              </g>
            ) : (
              <g key={n.key} {...attributes}>
                <Link to={transcript(n.report!)} aria-label={title}>
                  {mark}
                </Link>
              </g>
            );
          })}
        </svg>
      </div>
      <div className="ed-legend">
        {hover ? (
          <span>
            {hover.event ? category(hover.event) : '汇报'} · {label(hover)}
          </span>
        ) : (
          <>
            <span className="decision">决策</span>
            <span className="commitment">承诺</span>
            <span className="tension">分歧</span>
            <span className="other">其他</span>
            <span className="report">汇报</span>
          </>
        )}
      </div>
    </>
  );
}
