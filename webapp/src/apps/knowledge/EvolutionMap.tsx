import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Maximize2, Minimize2, Minus, Plus, RotateCcw, Search, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Evolution, StoryNode } from './storiesApi';
import { EvolutionOverview, type OverviewPosition } from './EvolutionOverview';
import { EventFlow, category, day, neighborhood, relation, transcript } from './EvolutionRelations';
import './evolution-map.css';

type Props = {
  members: StoryNode[];
  evolution: Evolution;
  scene?: 'line' | 'phase' | 'local';
  setScene?: (scene: 'line' | 'phase' | 'local') => void;
  selectedKey?: string | null;
  onSelect: (key: string | null) => void;
  onOpenNode?: (kind: string, id: string) => void;
};
const memberKey = (m: StoryNode) => m.kind + ':' + m.id;
export function EvolutionMap({
  members,
  evolution,
  selectedKey,
  onSelect,
  onOpenNode,
  scene = 'local',
  setScene,
}: Props) {
  const overview = scene !== 'local';
  const previousScope = useRef<'line' | 'phase'>('line');
  useEffect(() => {
    if (scene !== 'local') previousScope.current = scene;
  }, [scene]);
  const { phases, links, spine = [] } = evolution;
  const nodes = useMemo(() => new Map(members.map((m) => [m.key, m])), [members]);
  const phasesByKey = useMemo(
    () => new Map(phases.flatMap((p, i) => p.ids.map((id) => [id, p.start ? '阶段 ' + (i + 1) : '日期待补'] as const))),
    [phases],
  );
  const root = nodes.get(evolution.focus ?? phases[0]?.lead) ?? members[0];
  const center = members.find((m) => memberKey(m) === selectedKey) ?? root;
  const [history, remember] = useState<string[]>([]);
  const [query, search] = useState<string | null>(null);
  const [list, setList] = useState<'全部' | '主链' | '本阶段重点'>('全部');
  const [limit, more] = useState(40);
  const [full, expand] = useState(false);
  const overviewScale = useState(100);
  const localScale = useState(100);
  const [zoom, scale] = overview ? overviewScale : localScale;
  const position = useRef<OverviewPosition | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (typeof window === 'undefined' || (!full && query === null)) return;
    function close(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      if (query !== null) search(null);
      else expand(false);
    }
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [full, query]);

  if (!center) return null;
  const { before, after } = neighborhood(center.key, links, nodes, phasesByKey);
  const phase = phases.find((p) => p.ids.includes(center.key));
  const highlights = phase?.highlights ?? [];

  const results =
    query === null
      ? []
      : (list === '全部'
          ? members
          : (list === '主链' ? spine : highlights).flatMap((id) => nodes.get(id) ?? [])
        ).filter((m) =>
          (m.title + ' ' + category(m) + ' ' + day(m.at)).toLowerCase().includes(query.trim().toLowerCase()),
        );
  function move(n: StoryNode) {
    if (n.key !== center.key) remember((h) => [...h.slice(-39), memberKey(center)]);
    onSelect(memberKey(n));
    search(null);
    canvas.current?.scrollTo?.(0, 0);
  }
  function reset() {
    position.current = null;
    scale(100);
    remember([]);
    onSelect(memberKey(root));
    search(null);
    canvas.current?.scrollTo?.(0, 0);
  }
  return (
    <div className={'em-map' + (full ? ' em-full' : '')}>
      <div className="em-controls">
        {setScene && (
          <>
            <button
              type="button"
              aria-pressed={overview}
              onClick={() => {
                if (!overview) setScene(previousScope.current);
                else scale(100);
              }}
            >
              全景
            </button>
            <button type="button" aria-pressed={!overview} onClick={() => setScene('local')}>
              局部
            </button>
          </>
        )}
        {history.length > 0 && (
          <button
            type="button"
            aria-label="返回上一事件"
            onClick={() => {
              onSelect(history.at(-1)!);
              remember(history.slice(0, -1));
            }}
          >
            <ArrowLeft size={16} />
          </button>
        )}
        <button
          type="button"
          aria-label="查找事件"
          aria-expanded={query !== null}
          onClick={() => {
            search(query === null ? '' : null);
            setList('全部');
            more(40);
          }}
        >
          {query === null ? <Search size={15} /> : <X size={15} />}
          <span className="ep-search-label">查找事件</span>
        </button>
        <div style={{ flex: 1 }} />
        <button
          type="button"
          aria-label="缩小"
          disabled={zoom <= (overview ? 100 : 75)}
          onClick={() => scale(zoom - 25)}
        >
          <Minus size={14} />
        </button>
        <button type="button" aria-label="复位" title="回到关键事件" onClick={reset}>
          {zoom === 100 ? <RotateCcw size={14} /> : zoom + '%'}
        </button>
        <button type="button" aria-label="放大" disabled={zoom >= 200} onClick={() => scale(zoom + 25)}>
          <Plus size={14} />
        </button>
        <button type="button" aria-label={full ? '退出全屏' : '全屏'} onClick={() => expand(!full)}>
          {full ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </button>
      </div>
      {query !== null && (
        <div className="em-find">
          <input
            aria-label="搜索事件"
            autoFocus
            type="search"
            placeholder={'搜索全部 ' + members.length + ' 件事件'}
            value={query}
            onChange={(e) => {
              search(e.target.value);
              more(40);
            }}
          />
          <div className="em-filters">
            {(['全部', '主链', '本阶段重点'] as const).map((name) =>
              name === '主链' && !spine.length ? null : (
                <button
                  key={name}
                  type="button"
                  aria-pressed={name === list}
                  onClick={() => {
                    setList(name);
                    more(40);
                  }}
                >
                  {name}
                </button>
              ),
            )}
          </div>
          {results.slice(0, limit).map((m) => (
            <button type="button" key={m.key} aria-label={'定位 ' + m.title} onClick={() => move(m)}>
              <small>
                {day(m.at)} · {category(m)}
              </small>
              {m.title}
            </button>
          ))}
          {!results.length && <p>未找到匹配事件</p>}
          {limit < results.length && (
            <button type="button" onClick={() => more(limit + 40)}>
              加载更多 · {limit}/{results.length}
            </button>
          )}
        </div>
      )}
      {overview ? (
        <EvolutionOverview
          members={members}
          model={evolution}
          phase={scene === 'phase' ? phase : undefined}
          center={center}
          zoom={zoom}
          position={position}
          pick={move}
          openPhase={(n) => {
            move(n);
            setScene?.('phase');
            scale(100);
          }}
          local={() => setScene?.('local')}
        />
      ) : (
        <div className="em-canvas" ref={canvas}>
          <div className="em-graph" style={{ zoom: zoom / 100 }} key={center.key}>
            <EventFlow
              center={center}
              before={before}
              after={after}
              spine={spine}
              move={move}
              open={() => onOpenNode?.(center.kind, center.id)}
            />
            {!before.length && !after.length && <p>暂无可回查原文的直接关系</p>}
          </div>
        </div>
      )}
      <div className="em-evidence">
        <button type="button" onClick={() => onOpenNode?.(center.kind, center.id)}>
          {day(center.at)} · {category(center)}原始证据 <ArrowUpRight size={14} />
        </button>
        {!overview && <div>{center.title}</div>}
        {!!(before.length + after.length) && (
          <details>
            <summary>关系原文 · {before.length + after.length}</summary>
            {[...before, ...after].map(({ link, node }, i) => (
              <Link key={i} to={transcript(link)}>
                {day(link.at)} · {relation(link)} #{link.turn} {node?.title}
              </Link>
            ))}
          </details>
        )}
      </div>
    </div>
  );
}
