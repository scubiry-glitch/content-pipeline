import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EvolutionDots } from './EvolutionDots';
import { Link } from 'react-router-dom';
import { buildPanorama, type MapPoint, type Edge } from './evolutionPanorama';
import { category, day, relation, transcript } from './EvolutionRelations';
import type { Evolution, StoryNode } from './storiesApi';
import './evolution-overview.css';

export type OverviewPosition = { scope: string; zoom: number; x: number; y: number; track: number; strip: number };

type Props = {
  members: StoryNode[];
  model: Evolution;
  phase?: Evolution['phases'][number];
  center: StoryNode;
  zoom: number;
  position: React.MutableRefObject<OverviewPosition | null>;
  pick: (n: StoryNode) => void;
  openPhase: (n: StoryNode) => void;
  local: () => void;
};

function Wire({ edge, horizontal = false, reverse = false }: { edge: Edge; horizontal?: boolean; reverse?: boolean }) {
  const { link } = edge;
  return (
    <Link
      className={horizontal ? 'ep-across' : 'ep-down'}
      data-reverse={reverse}
      to={transcript(link)}
      title={day(link.at) + ' · 查看原话 #' + link.turn}
      aria-label={relation(link) + ' · 查看原话 #' + link.turn}
    >
      <span>{relation(link)}</span>
    </Link>
  );
}

type Slot = 'top' | 'bottom' | 'main' | 'row';
type RenderPoint = (p: MapPoint, slot: Slot) => React.ReactNode;

function Branches({
  anchor,
  items,
  side,
  limit,
  center,
  render,
}: {
  anchor: MapPoint;
  items: Edge[];
  side: 'top' | 'bottom';
  limit: number;
  center: string;
  render: RenderPoint;
}) {
  const [expanded, set] = useState(false);
  const top = side === 'top';
  const other = (e: Edge) => (e.to === anchor ? e.from : e.to);
  const selected = items.find((e) => other(e).key === center);
  const hidden = items.length - limit;
  const shown = items.slice(0, expanded ? items.length : limit);
  if (selected && !shown.includes(selected)) shown[shown.length - 1] = selected;
  if (!items.length) return null;
  return (
    <div className={'ep-branches ' + side}>
      {shown.map((edge, i) => (
        <div className="ep-arm" key={i}>
          {i === 0 && <Wire edge={edge} reverse={top && edge.from === anchor} />}
          {i > 0 && (
            <Link className="ep-extra-label" to={transcript(edge.link)}>
              {top && edge.from === anchor ? '↑ ' : '↓ '}
              {relation(edge.link)} · 原话 #{edge.link.turn}
            </Link>
          )}
          {render(other(edge), side)}
        </div>
      ))}
      {hidden > 0 && (
        <button
          type="button"
          className="ep-more"
          aria-expanded={expanded}
          aria-label={(expanded ? '收起' : '展开') + (top ? '上' : '下') + '方支线 ' + hidden}
          onClick={() => set(!expanded)}
        >
          {expanded ? '收起支线' : '＋ 另 ' + hidden + ' 条关联'}
        </button>
      )}
    </div>
  );
}

function OtherGroup({ group, center, render }: { group: Edge[]; center: string; render: RenderPoint }) {
  const [expanded, set] = useState(false);
  const selected = group.find((e) => e.from.key === center || e.to.key === center);
  return (
    <div className="ep-group">
      {(expanded ? group : [selected ?? group[0]]).map((edge, i) => (
        <div className="ep-pair" key={i}>
          {render(edge.from, 'row')}
          <Wire edge={edge} horizontal />
          {render(edge.to, 'row')}
        </div>
      ))}
      {group.length > 1 && (
        <button type="button" className="ep-more" aria-expanded={expanded} onClick={() => set(!expanded)}>
          {expanded ? '收起本组' : '＋ 本组另 ' + (group.length - 1) + ' 条关系'}
        </button>
      )}
    </div>
  );
}

export function EvolutionOverview(props: Props) {
  return <OverviewContent key={props.phase?.id ?? props.phase?.lead ?? 'all'} {...props} />;
}

function OverviewContent({ members, model, phase, center, zoom, position, pick, openPhase, local }: Props) {
  const map = useMemo(() => buildPanorama(members, model, phase), [members, model, phase]);
  const { columns, remaining, isolated } = map;
  const [allGroups, showGroups] = useState(false);
  const [loose, showLoose] = useState(!map.edges.length);
  const [count, more] = useState(20);
  const viewport = useRef<HTMLDivElement>(null);
  const scope = phase?.id ?? phase?.lead ?? 'all';
  const mounted = useRef(false);
  const dots = zoom < 150;
  // 退出时同步记录实际位置。触屏滑动后立即点入局部，最后一次 scroll 事件可能尚未触发。
  useLayoutEffect(() => {
    const box = viewport.current;
    if (!box) return;
    return () => {
      position.current = {
        scope,
        zoom,
        x: box.scrollLeft,
        y: box.scrollTop,
        track: box.querySelector('.ep-track')?.scrollLeft ?? 0,
        strip: box.querySelector('.ed-spine')?.scrollLeft ?? 0,
      };
    };
  }, [scope, zoom, position]);
  useLayoutEffect(() => {
    const box = viewport.current;
    if (!box) return;
    const previous = position.current;
    if (!mounted.current) {
      mounted.current = true;
      if (previous && previous.scope === scope && previous.zoom === zoom) {
        box.scrollLeft = previous.x;
        box.scrollTop = previous.y;
        const track = box.querySelector('.ep-track');
        const strip = box.querySelector('.ed-spine');
        if (track) track.scrollLeft = previous.track;
        if (strip) strip.scrollLeft = previous.strip;
        return;
      }
      if (dots) return;
    }
    if (dots && zoom === 100) {
      box.scrollTop = 0;
      box.scrollLeft = 0;
    }

    const node = box?.querySelector('[aria-pressed="true"]');
    if (!node) return;
    const rect = node.getBoundingClientRect(),
      bounds = box.getBoundingClientRect();
    const track = node.closest('.ep-track');
    if (track) {
      const frame = track.getBoundingClientRect();
      if (rect.left < frame.left || rect.right > frame.right)
        track.scrollLeft += rect.left - frame.left + (rect.width - track.clientWidth) / 2;
    }
    if (dots && (rect.left < bounds.left || rect.right > bounds.right))
      box.scrollLeft += rect.left - bounds.left + (rect.width - box.clientWidth) / 2;
    if (rect.top < bounds.top || rect.bottom > bounds.bottom)
      box.scrollTop += rect.top - bounds.top + (rect.height - box.clientHeight) / 2;
  }, [zoom, center.key, dots, scope, position]);

  const active = map.nodes.find((p) => p.key === center.key);
  const outside = map.nodes.filter((p) => p.external).length;
  const name = (index: number) =>
    model.phases[index]?.start ? '阶段 ' + String(index + 1).padStart(2, '0') : '日期待补';
  const depth = 1 + Math.max(0, Math.floor((zoom - 150) / 25));
  const visible = remaining.slice(0, allGroups ? remaining.length : depth + 1);
  const selectedGroup = remaining.find((group) => group.some((e) => e.from === active || e.to === active));
  if (selectedGroup && !visible.includes(selectedGroup)) visible[visible.length - 1] = selectedGroup;
  const unlinked = loose ? isolated.slice(0, count) : [];
  if (active?.isolated && !unlinked.includes(active)) unlinked.unshift(active);

  function render(point: MapPoint, slot: Slot) {
    const { event, report, external } = point;
    if (report)
      return (
        <Link className="ep-card report" to={transcript(report)}>
          <small>后续汇报 · {day(report.at)}</small>
          <strong>
            {relation(report)} · 原话 #{report.turn}
          </strong>
        </Link>
      );
    if (!event) return null;
    return (
      <button
        type="button"
        className="ep-card"
        data-slot={slot}
        data-point={point.key}
        data-external={external}
        aria-pressed={center.key === point.key}
        title={event.title}
        onClick={() => pick(event)}
      >
        <small>
          <span>
            {external ? '跨段 · ' : ''}
            {category(event)}
          </span>
          <time>{day(event.at)}</time>
        </small>
        <strong>{event.title}</strong>
      </button>
    );
  }

  return (
    <div
      className="ep-overview"
      style={
        {
          '--ep-size': 14 + (depth - 1) + 'px',
          '--ep-lines': depth + 1,
          '--ep-width': depth === 1 ? 'clamp(126px, calc((100cqi - 64px) / 2), 161px)' : 152 + (depth - 1) * 42 + 'px',
        } as React.CSSProperties
      }
    >
      <div className="ep-stats">
        <span>
          {map.edges.length} 条关系 · {isolated.length} 件未关联{outside > 0 && ' · ' + outside + ' 件跨段引用'}
        </span>
        {!!map.edges.length && <span>{dots ? '点事件看局部 · 放大看卡片' : '点关系查原话'}</span>}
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
      {!phase && (!dots || !columns.length) && model.phases.length > 1 && (
        <div className="ep-phases">
          {model.phases.map((p, i) => {
            const lead = members.find((m) => m.key === p.lead);
            return (
              lead && (
                <button
                  type="button"
                  key={p.lead}
                  title={p.name}
                  aria-label={'聚焦' + name(i)}
                  onClick={() => openPhase(lead)}
                >
                  {p.start ? String(i + 1).padStart(2, '0') : '待补'} · {p.ids.length}
                </button>
              )
            );
          })}
        </div>
      )}
      <div className="ep-window" ref={viewport}>
        {dots && !!columns.length && (
          <EvolutionDots
            map={map}
            phases={model.phases}
            phase={!!phase}
            center={center}
            zoom={zoom}
            open={(n) => {
              pick(n);
              local();
            }}
            openPhase={openPhase}
          />
        )}
        {!dots && !!columns.length && (
          <div className="ep-track" tabIndex={0} role="region" aria-label="左右滚动查看事件关系">
            <div
              className="ep-chain"
              role="group"
              aria-label={columns.some((c) => c.next?.main) ? '跨会主链' : '重点关系'}
              style={{ gridTemplateColumns: 'repeat(' + columns.length + ', minmax(var(--ep-width), 1fr))' }}
            >
              {columns.map((c) => (
                <div className="ep-column" key={c.point.key}>
                  <Branches
                    anchor={c.point}
                    items={c.top}
                    side="top"
                    limit={depth}
                    center={center.key}
                    render={render}
                  />
                  <div className="ep-anchor">
                    {render(c.point, 'main')}
                    {c.next && <Wire edge={c.next} horizontal />}
                  </div>
                  <Branches
                    anchor={c.point}
                    items={c.bottom}
                    side="bottom"
                    limit={depth}
                    center={center.key}
                    render={render}
                  />
                </div>
              ))}
            </div>
          </div>
        )}
        {!dots && !!remaining.length && (
          <div className="ep-others">
            <div className="ep-subhead">其他关系 · {remaining.length} 组</div>
            {visible.map((group) => (
              <OtherGroup key={remaining.indexOf(group)} group={group} center={center.key} render={render} />
            ))}
            {remaining.length > depth + 1 && (
              <button
                className="ep-more"
                type="button"
                aria-expanded={allGroups}
                onClick={() => showGroups(!allGroups)}
              >
                {allGroups ? '收起其他关系' : '＋ 展开其余 ' + (remaining.length - visible.length) + ' 组'}
              </button>
            )}
          </div>
        )}
        {!!isolated.length && (
          <div className="ep-loose">
            {!map.edges.length && <p>暂无可回查原话的关系</p>}
            <button
              type="button"
              className="ep-more"
              aria-label={'未关联事件 ' + isolated.length}
              aria-expanded={loose}
              onClick={() => showLoose(!loose)}
            >
              {loose ? '−' : '＋'} 未关联事件 · {isolated.length}
            </button>
            {unlinked.map((p) => (
              <div key={p.key}>{render(p, 'row')}</div>
            ))}
            {loose && unlinked.length < isolated.length && (
              <button className="ep-more" type="button" onClick={() => more(count + 20)}>
                加载更多 · {unlinked.length}/{isolated.length}
              </button>
            )}
          </div>
        )}
      </div>
      <div className="ep-selected" aria-live="polite">
        <div>
          <small>
            {active && name(active.phase)} · {day(center.at)} · {category(center)}
          </small>
          <strong>{center.title}</strong>
        </div>
        <button type="button" onClick={local}>
          查看局部
        </button>
      </div>
    </div>
  );
}
