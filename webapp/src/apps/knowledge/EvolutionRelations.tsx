import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { meetingTranscriptTurnLink } from '../../shared/appLinks';
import { relationLabels } from './StorylinePerspectives';
import type { EvolutionLink, StoryNode } from './storiesApi';

const labels: Record<string, string> = {
  decision: '决策',
  commitment: '承诺',
  tension: '分歧',
  judgment: '判断',
  assumption: '假设',
  counterfactual: '备选',
  meeting_question: '问题',
  document: '文档',
  discussion: '讨论',
};
export const day = (at?: string | null) => at?.slice(0, 10) || '日期待补';
export const category = (node: StoryNode) => labels[node.signalType || node.kind] ?? '事件';
export const transcript = (link: EvolutionLink) => meetingTranscriptTurnLink(link.meetingId, link.turn);
export const relation = (link: EvolutionLink) =>
  link.rel === 'implements' ? '承接执行' : (relationLabels[link.rel] ?? '关联');

type Branch = { node?: StoryNode; link: EvolutionLink; phase?: string };
export function neighborhood(
  key: string,
  links: EvolutionLink[],
  nodes: Map<string, StoryNode>,
  phases: Map<string, string>,
) {
  const before: Branch[] = [],
    after: Branch[] = [];
  for (const link of links) {
    if (link.from !== key && link.to !== key) continue;
    if (!link.meetingId || !Number.isSafeInteger(link.turn) || link.turn < 1) continue;
    const peer = link.to === key ? link.from : link.to;
    const node = peer ? nodes.get(peer) : undefined;
    if (peer && !node) continue;
    // 兼容滚动发布时旧接口的反向引用。
    const reverse = link.cross || !link.from || ['implements', 'resolves', 'abstracted_from'].includes(link.rel);
    const origin = link.origin ?? (reverse ? link.to : link.from);
    const phase = peer && phases.get(peer) !== phases.get(key) ? phases.get(peer) : undefined;
    (origin === key ? after : before).push({ node, link, phase });
  }
  const order = (a: Branch, b: Branch) =>
    Number(b.link.cross) - Number(a.link.cross) || b.link.at.localeCompare(a.link.at);
  return { before: before.sort(order), after: after.sort(order) };
}

export function EventCard({
  node,
  center,
  phase,
  go,
}: {
  node: StoryNode;
  center?: boolean;
  phase?: string;
  go: () => void;
}) {
  return (
    <button
      type="button"
      className={'em-event' + (center ? ' em-center' : '')}
      data-map-id={node.key}
      aria-label={center ? '查看原始证据' : '查看关系 ' + node.title}
      title={node.title}
      onClick={go}
    >
      <span>
        {category(node)}
        {phase && ' · ' + phase}
        <time>{day(node.at)}</time>
      </span>
      <strong>{node.title}</strong>
    </button>
  );
}

export function Branches({
  items,
  top = false,
  move,
}: {
  items: Branch[];
  top?: boolean;
  move: (n: StoryNode) => void;
}) {
  const [page, setPage] = useState(0);
  if (!items.length) return null;
  const pages = Math.ceil(items.length / 2);
  const index = page % pages;
  const visible = items.slice(index * 2, index * 2 + 2);
  const single = visible.length === 1;
  const side = top ? '上游' : '下游';
  const pager = pages > 1 && (
    <div className="em-pages">
      <button type="button" aria-label={'上一组' + side} onClick={() => setPage((index + pages - 1) % pages)}>
        <ChevronLeft size={14} />
      </button>
      {side} {index + 1} / {pages}
      <button type="button" aria-label={'下一组' + side} onClick={() => setPage((index + 1) % pages)}>
        <ChevronRight size={14} />
      </button>
    </div>
  );
  const cards = (
    <div className={'em-pair' + (single ? ' em-single' : '')}>
      {visible.map(({ node, link, phase }, i) =>
        node ? (
          <EventCard key={i} node={node} phase={phase} go={() => move(node)} />
        ) : (
          <Link key={i} className="em-event" to={transcript(link)}>
            <span>
              后续会议<time>{day(link.at)}</time>
            </span>
            <strong>
              {relation(link)} · 原话 #{link.turn}
            </strong>
          </Link>
        ),
      )}
    </div>
  );
  const path = single
    ? 'M50 0 V64'
    : top
      ? 'M22 0 V21 Q22 32 25 32 H33 Q36 32 36 43 V64'
      : 'M36 0 V21 Q36 32 33 32 H25 Q22 32 22 43 V64';
  const arrows = (
    <div className="em-arrows">
      {visible.map(({ link }, i) => {
        const x = single ? 50 : top ? 36 : 22;
        return (
          <div key={i}>
            <svg aria-hidden="true" viewBox="0 0 100 64" preserveAspectRatio="none">
              <path
                vectorEffect="non-scaling-stroke"
                d={path}
                transform={i ? 'translate(100 0) scale(-1 1)' : undefined}
              />
            </svg>
            <i style={{ left: (i ? 100 - x : x) + '%' }} />
            <Link
              className="em-caption"
              style={{ left: (single ? 50 : i ? 71 : 29) + '%' }}
              to={transcript(link)}
              title={day(link.at) + ' · 查看原话 #' + link.turn}
            >
              {relation(link)}
            </Link>
          </div>
        );
      })}
    </div>
  );
  return top ? (
    <>
      {pager}
      {cards}
      {arrows}
    </>
  ) : (
    <>
      {arrows}
      {cards}
      {pager}
    </>
  );
}
