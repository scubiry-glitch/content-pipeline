import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Maximize2, Minimize2, Minus, Plus, RotateCcw, Search } from 'lucide-react';
import type { Detail, Evolution, StoryNode } from './storiesApi';
import { Connections, LocalRelations, type Row } from './EvolutionRelations';
import './evolution-map.css';

type Mode = 'phases' | 'highlights' | 'all' | 'spine';
type Position = { mode: Mode; phase?: number; focus?: string; query: string; limit: number };
type Props = {
  members: StoryNode[];
  evolution: Evolution;
  steps?: Detail['causality']['steps'];
  selectedKey?: string | null;
  onSelect: (key: string | null) => void;
  onOpenNode?: (kind: string, id: string) => void;
};
const initial: Position = { mode: 'phases', query: '', limit: 40 };
const labels: Record<string, string> = {
  decision: '决议',
  commitment: '承诺',
  tension: '分歧',
  judgment: '判断',
  assumption: '假设',
  counterfactual: '备选',
  meeting_question: '问题',
  document: '文档',
  discussion: '讨论',
};
const date = (at?: string | null) => at?.slice(0, 10) || '日期待补';
const memberKey = (m: StoryNode) => m.kind + ':' + m.id;
const type = (m: StoryNode) => labels[m.signalType || m.kind] ?? '事件';
export function EvolutionMap({ members, evolution, steps, selectedKey, onSelect, onOpenNode }: Props) {
  const { phases, links, spine = [] } = evolution;
  const all = useMemo(() => new Map(members.map((m) => [m.key, m])), [members]);
  const [path, setPath] = useState<Position[]>(() => {
    const focus = members.find((m) => memberKey(m) === selectedKey)?.key;
    return focus ? [initial, { ...initial, focus }] : [initial];
  });
  const position = path[path.length - 1];
  const { mode, phase, query, limit } = position;
  const selected = position.focus ? all.get(position.focus) : undefined;
  const scope = phase == null ? undefined : phases[phase];
  const search = query.trim().toLocaleLowerCase();
  const overview = !search && mode === 'phases';
  const [zoom, setZoom] = useState(100);
  const [full, setFull] = useState(false);

  const canvas = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  useEffect(() => {
    if (!full) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFull(false);
    };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', escape);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', escape);
    };
  }, [full]);
  useEffect(() => {
    canvas.current?.scrollTo?.(0, 0);
  }, [position.focus, mode, phase, query]);
  const phaseById = useMemo(() => new Map(phases.flatMap((p, i) => p.ids.map((id) => [id, i] as const))), [phases]);
  const update = (patch: Partial<Position>) => setPath((p) => [...p.slice(0, -1), { ...position, ...patch }]);
  function navigate(next: Position) {
    const m = next.focus && all.get(next.focus);
    onSelect(m ? memberKey(m) : null);
    setPath((p) => [...p, next]);
  }
  const visit = (focus: string) => navigate({ ...position, focus, query: '' });
  function back() {
    const id = path.at(-2)?.focus;
    const m = id && all.get(id);
    onSelect(m ? memberKey(m) : null);
    setPath((p) => p.slice(0, -1));
  }
  function reset(next: Mode = 'phases') {
    setZoom(100);
    setPath([{ ...initial, mode: next }]);
    onSelect(null);
    canvas.current?.scrollTo?.(0, 0);
  }
  const universe = phases.flatMap((p) => p.ids);
  const ids = search
    ? universe.filter((id) => all.get(id)?.title.toLocaleLowerCase().includes(search))
    : mode === 'spine'
      ? spine
      : mode === 'all'
        ? (scope?.ids ?? universe)
        : (scope?.highlights ?? phases.map((p) => p.lead));
  const counts = new Map<string, number>();
  for (const link of links)
    for (const id of [link.to, link.from]) if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  const rows: Row[] = overview
    ? phases.map((p, i) => {
        const range = !p.start
          ? '日期待补'
          : date(p.start) + (date(p.end) !== date(p.start) ? ' 至 ' + date(p.end) : '');
        const stats = [
          range,
          p.decisions && p.decisions + ' 决议',
          p.commitments && p.commitments + ' 承诺',
          p.tracked && '已履约 ' + p.fulfilled + '/' + p.tracked,
          p.risks && p.risks + ' 风险或分歧',
          p.turns.length && p.turns.length + ' 转折',
        ].filter(Boolean);
        return {
          key: 'phase-' + i,
          title: p.name,
          meta: stats.join(' · '),
          badge: p.ids.length + ' 件',
          phase: i,
          accent: p.turns.length > 0 || spine.some((id) => phaseById.get(id) === i),
          at: p.start,
        };
      })
    : ids.slice(0, limit).flatMap((key) => {
        const m = all.get(key);
        if (!m) return [];
        const p = phases[phaseById.get(key)!];
        const pivot = p?.turns.includes(key);
        const meta = [date(m.at), type(m), pivot && '转折', spine.includes(key) && '主链']
          .filter(Boolean)
          .join(' · ');
        return [
          {
            key,
            title: m.title,
            meta,
            badge: counts.has(key) ? counts.get(key) + ' 关联' : '',
            accent: pivot || spine.includes(key),
            at: m.at,
          },
        ];
      });
  const extra = scope && scope.ids.length - scope.highlights.length;
  const scopeTitle = scope?.name ?? '全部阶段';
  return (
    <div className="em-map" data-full={full} aria-label="业务演变图">
      <div className="em-toolbar">
        {path.length > 1 && (
          <button type="button" aria-label="返回上一层" title="返回上一层" onClick={back}>
            <ArrowLeft />
          </button>
        )}
        <select aria-label="因果图层级" value={mode} onChange={(e) => reset(e.target.value as Mode)}>
          <option value="phases">业务阶段</option>
          {spine.length > 1 && <option value="spine">跨会主链</option>}
          <option value="highlights">关键事件</option>
          <option value="all">全部节点</option>
        </select>
        <label>
          <Search />
          <input
            type="search"
            value={query}
            placeholder="搜索事件"
            aria-label="搜索事件"
            onChange={(e) => update({ query: e.target.value, limit: initial.limit })}
          />
        </label>
        <div className="em-actions">
          <button
            type="button"
            title="缩小"
            aria-label="缩小"
            disabled={zoom <= 70}
            onClick={() => setZoom(zoom - 10)}
          >
            <Minus />
          </button>
          <output>{zoom}%</output>
          <button
            type="button"
            title="放大"
            aria-label="放大"
            disabled={zoom >= 180}
            onClick={() => setZoom(zoom + 10)}
          >
            <Plus />
          </button>
          <button type="button" title="复位" aria-label="复位" onClick={() => reset()}>
            <RotateCcw />
          </button>
          <button
            type="button"
            title={full ? '退出全屏' : '全屏'}
            aria-label={full ? '退出全屏' : '全屏'}
            onClick={() => setFull(!full)}
          >
            {full ? <Minimize2 /> : <Maximize2 />}
          </button>
        </div>
      </div>
      <div className="em-caption">
        {search
          ? '全线搜索 · ' + ids.length + ' 件'
          : selected
            ? '局部关系 · ' + (phases[phaseById.get(selected.key)!]?.name ?? scopeTitle)
            : overview
              ? phases.filter((p) => p.start).length +
                ' 个阶段 · ' +
                members.length +
                ' 件证据 · ' +
                links.length +
                ' 条业务关系'
              : mode === 'spine'
                ? '跨会主链 · ' + ids.length + ' 件'
                : scopeTitle + ' · ' + ids.length + ' 件'}
        {overview && spine.length > 1 && (
          <button type="button" onClick={() => navigate({ ...initial, mode: 'spine' })}>
            查看主链 · {spine.length} 件 ›
          </button>
        )}
      </div>
      <div
        className="em-viewport"
        ref={canvas}
        onPointerDown={(e) => {
          if (e.pointerType === 'touch' || e.button !== 0) return;
          drag.current = {
            x: e.clientX,
            y: e.clientY,
            left: e.currentTarget.scrollLeft,
            top: e.currentTarget.scrollTop,
            moved: false,
          };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || !e.buttons) return;
          if (!d.moved && Math.hypot(d.x - e.clientX, d.y - e.clientY) < 5) return;
          if (!d.moved) e.currentTarget.setPointerCapture(e.pointerId);
          d.moved = true;
          e.currentTarget.scrollTo(d.left + d.x - e.clientX, d.top + d.y - e.clientY);
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
      >
        <div className="em-sheet" style={{ zoom: zoom / 100 }}>
          {selected && !search ? (
            <LocalRelations
              nodeType={type(selected)}
              node={selected}
              links={links}
              all={all}
              steps={steps}
              visit={visit}
              open={onOpenNode}
            />
          ) : (
            <>
              {scope && !search && (
                <p>
                  {scope.summary || all.get(scope.lead)?.title}
                  {!!scope.tracked && (
                    <small>
                      {' '}
                      · 已履约 {scope.fulfilled}/{scope.tracked}
                    </small>
                  )}
                </p>
              )}
              {!rows.length && <p role="status">没有匹配事件。</p>}
              <div className="em-rows">
                {rows.map((row, i) => (
                  <div className="em-row" key={row.key} data-accent={row.accent} data-dated={!!row.at}>
                    <span>{overview && row.at ? String(i + 1).padStart(2, '0') : '·'}</span>
                    <button
                      type="button"
                      data-map-id={row.key}
                      title={row.title}
                      aria-label={(overview ? '展开阶段 ' : '查看关系 ') + row.title}
                      onClick={() =>
                        overview ? navigate({ ...initial, mode: 'highlights', phase: row.phase }) : visit(row.key)
                      }
                    >
                      <span>
                        <strong>{row.title}</strong>
                        <small>{row.meta}</small>
                      </span>
                      <em>{row.badge}</em>
                      <ChevronRight size={14} />
                    </button>
                  </div>
                ))}
                <Connections rows={rows} links={links} phaseById={phaseById} overview={overview} />
              </div>
              {!search && scope && mode === 'highlights' && !!extra && (
                <button
                  type="button"
                  className="em-more"
                  aria-label={`展开其余 ${extra} 件`}
                  onClick={() => navigate({ ...position, mode: 'all', limit: Math.max(80, limit) })}
                >
                  展开其余 {extra} 件
                </button>
              )}
              {!overview && ids.length > limit && (
                <button type="button" className="em-more" onClick={() => update({ limit: limit + 40 })}>
                  继续加载 · {limit}/{ids.length}
                </button>
              )}
            </>
          )}
        </div>
      </div>
      <div className="em-legend">虚线为时间顺序，实线为有原文依据的业务关系。点击事件可查原文。</div>
    </div>
  );
}
