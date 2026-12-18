import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { buildPanorama, type MapPoint } from './evolutionPanorama';
import { category, day, relation, transcript } from './EvolutionRelations';
import type { Evolution, StoryNode } from './storiesApi';
import './evolution-overview.css';

type Props = {
  members: StoryNode[];
  model: Evolution;
  phase?: Evolution['phases'][number];
  center: StoryNode;
  zoom: number;
  pick: (n: StoryNode) => void;
  openPhase: (n: StoryNode) => void;
  local: () => void;
};
const label = (n: MapPoint) =>
  n.event?.title ?? (n.report && relation(n.report) + ' · 原话 #' + n.report.turn) ?? '';
function path(a: MapPoint, b: MapPoint) {
  if (a.phase !== b.phase) {
    const level = Math.min(a.y, b.y) - 14;
    return (
      'M' +
      a.x +
      ' ' +
      (a.y - 5) +
      ' Q' +
      a.x +
      ' ' +
      level +
      ' ' +
      (a.x + 9) +
      ' ' +
      level +
      ' H' +
      (b.x - 9) +
      ' Q' +
      b.x +
      ' ' +
      level +
      ' ' +
      b.x +
      ' ' +
      (b.y - 6)
    );
  }
  const mid = (a.x + b.x) / 2;
  if (a.x === b.x)
    return (
      'M' +
      a.x +
      ' ' +
      a.y +
      ' C' +
      (a.x + 18) +
      ' ' +
      a.y +
      ' ' +
      (b.x + 18) +
      ' ' +
      b.y +
      ' ' +
      (b.x + 5) +
      ' ' +
      b.y
    );
  const dx = Math.sign(b.x - a.x) * 6;
  return (
    'M' + (a.x + dx) + ' ' + a.y + ' C' + mid + ' ' + a.y + ' ' + mid + ' ' + b.y + ' ' + (b.x - dx) + ' ' + b.y
  );
}

export function EvolutionOverview({ members, model, phase, center, zoom, pick, openPhase, local }: Props) {
  const map = useMemo(() => buildPanorama(members, model, phase), [members, model, phase]);
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = viewport.current;
    if (!box || zoom === 100) return;
    const dot = box.querySelector('.ep-halo')?.getBoundingClientRect();
    const bounds = box.getBoundingClientRect();
    if (dot) {
      box.scrollLeft += dot.left + dot.width / 2 - bounds.left - bounds.width / 2;
      box.scrollTop += dot.top + dot.height / 2 - bounds.top - bounds.height / 2;
    }
  }, [zoom, center.key]);
  const [hover, setHover] = useState<MapPoint>();
  const marker = useId().replace(/:/g, '');
  const active = hover ?? map.nodes.find((n) => n.key === center.key);
  const nearby = new Set(
    map.edges.flatMap((e) => (e.from === active || e.to === active ? [e.from.key, e.to.key] : [])),
  );
  const isolated = map.nodes.filter((n) => n.isolated).length;
  const outside = map.nodes.filter((n) => n.external).length;
  const name = (index: number) =>
    model.phases[index]?.start ? '阶段 ' + String(index + 1).padStart(2, '0') : '日期待补';
  const focus = active?.event;
  const compact = map.nodes.length <= 16;
  const spine = (model.spine ?? []).flatMap((id) => map.nodes.find((n) => n.key === id)?.event ?? []);
  return (
    <div className="ep-overview">
      <div className="ep-stats">
        <span>
          {map.edges.length} 条关系 · {isolated} 件未关联{outside > 0 && ' · ' + outside + ' 件跨段引用'}
        </span>
        <span>{phase ? '选点查看事件 · 可放大' : '选点查看事件 · 点阶段编号聚焦'}</span>
      </div>
      {phase && !!phase.basis?.length && (
        <details className="ep-basis">
          <summary>分段依据 · {phase.reason}</summary>
          {phase.basis.map((key) => {
            const item = members.find((m) => m.key === key);
            return (
              item && (
                <button type="button" key={key} onClick={() => pick(item)}>
                  {day(item.at)} · {item.title}
                </button>
              )
            );
          })}
        </details>
      )}
      {spine.length > 1 && !phase && (
        <div className="ep-chain" aria-label="跨会主链">
          {spine.map((n, i) => (
            <button type="button" key={n.key} title={n.title} onClick={() => pick(n)}>
              <small>
                {i ? '→ ' : ''}
                {day(n.at)}
              </small>
              <strong>{n.title}</strong>
            </button>
          ))}
        </div>
      )}
      <div ref={viewport} className="ep-window" key={phase?.id ?? phase?.lead ?? 'all'} tabIndex={0}>
        <svg
          className="ep-graph"
          role="group"
          aria-label={phase ? '阶段全景' : '全线全景'}
          viewBox={'0 0 ' + map.width + ' ' + map.height}
          style={{
            width: zoom + '%',
            height: 'auto',
            maxHeight: zoom === 100 ? (compact ? '310px' : '560px') : undefined,
          }}
          onMouseLeave={() => setHover(undefined)}
        >
          <defs>
            <marker
              id={marker}
              viewBox="0 0 6 6"
              refX={5}
              refY={3}
              markerWidth={4}
              markerHeight={4}
              orient="auto-start-reverse"
            >
              <path d="M0 0L6 3L0 6Z" fill="currentColor" />
            </marker>
          </defs>
          {map.bands.map((b) => {
            const p = model.phases[b.index];
            const lead = members.find((n) => n.key === p?.lead);
            const title =
              (p?.start ? String(b.index + 1).padStart(2, '0') : '待补') + (b.count ? ' · ' + b.count : ' · 引用');
            const activate = () => lead && openPhase(lead);
            return (
              <g key={b.index}>
                <rect className="ep-band" x={b.left + 2} y={2} width={b.width - 4} height={map.height - 4} rx={6} />
                <g
                  role="button"
                  tabIndex={0}
                  className="ep-header"
                  aria-label={'聚焦' + name(b.index)}
                  onClick={activate}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') activate();
                  }}
                >
                  <title>{p?.name}</title>
                  <rect x={b.left + 2} y={2} width={b.width - 4} height={22} fill="transparent" />
                  <text x={b.left + b.width / 2} y={16} textAnchor="middle" fontSize={compact ? 8 : 14}>
                    {title}
                  </text>
                </g>
              </g>
            );
          })}
          {map.captions.map((c) => (
            <text
              key={c.node.key}
              x={c.x}
              y={c.y}
              className="ep-title"
              fontSize={compact ? 7 : 10}
              textAnchor="middle"
              onClick={() => {
                if (c.node.event) pick(c.node.event);
              }}
            >
              <title>{label(c.node)}</title>
              {label(c.node).slice(0, 14)}
              {label(c.node).length > 14 ? '…' : ''}
            </text>
          ))}
          {map.edges.map((e, i) => {
            const lit = e.from === active || e.to === active;
            return (
              <path
                key={i}
                className={'ep-edge' + (lit ? ' lit' : e.main ? ' chain' : '')}
                markerEnd={'url(#' + marker + ')'}
                d={path(e.from, e.to)}
              >
                <title>
                  {relation(e.link)} · #{e.link.turn}
                </title>
              </path>
            );
          })}
          {map.nodes.map((n) => {
            const title = label(n);
            const lit = n.key === active?.key;
            const type = n.isolated
              ? 'loose'
              : n.external
                ? 'outer'
                : n.report
                  ? 'report'
                  : (n.event?.signalType ?? 'other');
            const mark = (
              <>
                <title>{title}</title>
                <circle r={7} fill="transparent" />
                {lit && <circle className="ep-halo" r={7} />}
                <circle
                  className={'ep-node ' + type + (lit || nearby.has(n.key) ? ' lit' : '')}
                  r={lit ? 5 : n.isolated ? 3 : 4}
                />
              </>
            );
            return (
              <g
                key={n.key}
                transform={'translate(' + n.x + ' ' + n.y + ')'}
                className="ep-point"
                data-point={n.key}
                onMouseEnter={() => setHover(n)}
                onFocus={() => setHover(n)}
                onBlur={() => setHover(undefined)}
              >
                {n.event ? (
                  <g
                    tabIndex={0}
                    role="button"
                    aria-label={'选中 ' + title}
                    onClick={() => {
                      pick(n.event!);
                      setHover(undefined);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        pick(n.event!);
                      }
                    }}
                  >
                    {mark}
                  </g>
                ) : (
                  n.report && (
                    <Link to={transcript(n.report)} aria-label={title}>
                      {mark}
                    </Link>
                  )
                )}
              </g>
            );
          })}
        </svg>
      </div>
      <div className="ep-legend">
        <span className="decision">决策</span>
        <span className="commitment">承诺</span>
        <span className="tension">分歧</span>
        <span className="other">其他</span>
        <span className="report">汇报</span>
        <span className="loose">未关联</span>
      </div>
      <div className="ep-selected" aria-live="polite">
        <div>
          <small>
            {active && name(active.phase)} · {day(focus?.at ?? active?.report?.at)} ·{' '}
            {focus ? category(focus) : '汇报'}
          </small>
          <strong>{active && label(active)}</strong>
        </div>
        <button type="button" onClick={local}>
          查看局部
        </button>
      </div>
    </div>
  );
}
