import { Link } from 'react-router-dom';
import { meetingTranscriptTurnLink } from '../../shared/appLinks';
import { relationLabels } from './StorylinePerspectives';
import type { StoryNode, Detail, EvolutionLink } from './storiesApi';

export type Row = {
  key: string;
  title: string;
  meta: string;
  badge: string;
  accent: boolean;
  phase?: number;
  at?: string | null;
};

// 左侧虚线只代表时间。右侧实线只连接当前可见、且有直接业务关系的两端。
export function Connections({
  rows,
  links,
  phaseById,
  overview,
}: {
  rows: Row[];
  links: EvolutionLink[];
  phaseById: Map<string, number>;
  overview: boolean;
}) {
  const order = new Map(rows.map((row, i) => [row.key, i]));
  const locate = (id: string) => order.get(overview ? 'phase-' + phaseById.get(id) : id);
  const pairs = new Map<string, { start: number; end: number; captions: Set<string> }>();
  for (const link of links) {
    if (!link.from) continue;
    const a = locate(link.to),
      b = locate(link.from);
    if (a == null || b == null || a === b) continue;
    const start = Math.min(a, b),
      end = Math.max(a, b),
      key = start + '-' + end;
    if (!pairs.has(key)) pairs.set(key, { start, end, captions: new Set() });
    pairs.get(key)!.captions.add(relationLabels[link.rel] ?? '关联');
  }
  if (!pairs.size) return null;
  return (
    <svg
      className="em-links"
      viewBox={'0 0 52 ' + rows.length * 72}
      preserveAspectRatio="none"
      aria-label="业务关系"
    >
      {[...pairs].map(([id, { start, end, captions }]) => {
        const a = start * 72 + 36,
          b = end * 72 + 36,
          x = Math.min(48, 7 + (end - start) * 6);
        return (
          <g key={id}>
            <title>
              {rows[start].title} · {[...captions].join('、')} · {rows[end].title}
            </title>
            <path d={`M0 ${a} H${x - 6} Q${x} ${a} ${x} ${a + 6} V${b - 6} Q${x} ${b} ${x - 6} ${b} H0`} />
            <circle cx={2} cy={a} r={2.5} />
            <circle cx={2} cy={b} r={2.5} />
          </g>
        );
      })}
    </svg>
  );
}

export function LocalRelations({
  nodeType,
  node,
  all,
  links,
  steps,
  visit,
  open,
}: {
  nodeType: string;
  node: StoryNode;
  all: Map<string, StoryNode>;
  links: EvolutionLink[];
  steps?: Detail['causality']['steps'];
  visit: (id: string) => void;
  open?: (kind: string, id: string) => void;
}) {
  const direct = links.filter((e) => e.from === node.key || e.to === node.key);
  const index = steps?.findIndex((s) => s.eventIds.includes(node.key)) ?? -1;
  const adjacent = (delta: number) =>
    index < 0 ? [] : (steps?.[index + delta]?.eventIds ?? []).filter((k) => all.has(k));
  const nearby = direct.map((link) => {
    const id = link.to === node.key ? link.from : link.to;
    const peer = id ? all.get(id) : undefined;
    const subject = link.from === node.key ? '本项 → 关联项' : peer ? '关联项 → 本项' : '后续会议 → 本项';
    return { link, peer, subject };
  });
  return (
    <div className="em-local">
      <div className="em-focus">
        <small>
          {node.at?.slice(0, 10) || '日期待补'} · {nodeType}
        </small>
        <strong>{node.title}</strong>
        <button type="button" aria-label="查看原始证据" onClick={() => open?.(node.kind, node.id)}>
          查看原始证据 ›
        </button>
      </div>
      <h4>直接关系 · {direct.length}</h4>
      {!direct.length && <p>暂无带原文依据的直接关系。</p>}
      {nearby.map(({ link, peer, subject }, i) => (
        <div className="em-peer" key={i}>
          <small>
            {subject} · {relationLabels[link.rel] ?? '关联'} · {link.cross ? '跨会' : '同场'}
          </small>
          {peer && (
            <button type="button" onClick={() => visit(peer.key)}>
              {peer.title} ›
            </button>
          )}
          <Link to={meetingTranscriptTurnLink(link.meetingId, link.turn)}>
            {link.at.slice(0, 10)} 原话 #{link.turn}
          </Link>
        </div>
      ))}
      {[-1, 1].map((delta) => {
        const ids = adjacent(delta);
        return ids.length ? (
          <details key={delta}>
            <summary>
              {delta < 0 ? '上一时间组' : '下一时间组'} · {ids.length} 件 · 仅按时间相邻
            </summary>
            {ids.map((id) => (
              <button type="button" key={id} onClick={() => visit(id)}>
                {all.get(id)!.title} ›
              </button>
            ))}
          </details>
        ) : null;
      })}
    </div>
  );
}
