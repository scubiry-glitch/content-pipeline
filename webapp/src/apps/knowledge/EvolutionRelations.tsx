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
        <time data-short={day(node.at).slice(-5)}>{day(node.at)}</time>
      </span>
      <strong>{node.title}</strong>
    </button>
  );
}

// 有原文的主链相邻事件优先。分歧、阻塞与被否决的备选只放支线。
const lateral = new Set(['contested_by', 'blocks', 'rejected_at', 'same_as']);
function split(items: Branch[], adjacent?: string) {
  const weight = ({ link, node }: Branch) => {
    if (lateral.has(link.rel)) return 0;
    if (adjacent && node?.key === adjacent) return 5;
    if (link.cross && node && link.rel !== 'reaffirms') return 4;
    if (['implements', 'underpins', 'resolves', 'completes', 'cancels'].includes(link.rel)) return 3;
    return link.cross ? 2 : 1;
  };
  const [first, ...rest] = [...items].sort((a, b) => weight(b) - weight(a));
  return first && weight(first) > 0 ? { main: first, rest } : { main: undefined, rest: items };
}

type Position = 'left' | 'right' | 'top' | 'bottom';
function Arm({ items, position, move }: { items: Branch[]; position: Position; move: (n: StoryNode) => void }) {
  const [page, jump] = useState(0);
  if (!items.length) return null;
  const index = page % items.length;
  const { node, link, phase } = items[index];
  const side = position === 'top' ? '上方支线' : '下方支线';
  return (
    <>
      <div className="em-peer" data-position={position}>
        {node ? (
          <EventCard node={node} phase={phase} go={() => move(node)} />
        ) : (
          <Link className="em-event" to={transcript(link)}>
            <span>
              后续会议<time data-short={day(link.at).slice(-5)}>{day(link.at)}</time>
            </span>
            <strong>
              {relation(link)} · 原话 #{link.turn}
            </strong>
          </Link>
        )}
      </div>
      <div className="em-wire" data-wire={position}>
        <Link className="em-caption" to={transcript(link)} title={day(link.at) + ' · 查看原话 #' + link.turn}>
          {relation(link)}
        </Link>
        {items.length > 1 && (
          <div className="em-pages">
            <button
              type="button"
              aria-label={'上一条' + side}
              onClick={() => jump((index + items.length - 1) % items.length)}
            >
              <ChevronLeft size={14} />
            </button>
            {index + 1}/{items.length}
            <button type="button" aria-label={'下一条' + side} onClick={() => jump((index + 1) % items.length)}>
              <ChevronRight size={14} />
            </button>
          </div>
        )}
      </div>
    </>
  );
}

export function EventFlow({
  center,
  before,
  after,
  spine,
  move,
  open,
}: {
  center: StoryNode;
  before: Branch[];
  after: Branch[];
  spine: string[];
  move: (n: StoryNode) => void;
  open: () => void;
}) {
  const index = spine.indexOf(center.key);
  const incoming = split(before, index > 0 ? spine[index - 1] : undefined);
  const outgoing = split(after, index >= 0 ? spine[index + 1] : undefined);
  return (
    <div className="em-flow" role="group" aria-label="从左向右阅读主线，上下查看支线">
      {incoming.main && <Arm position="left" items={[incoming.main]} move={move} />}
      <EventCard node={center} center go={open} />
      {outgoing.main && <Arm position="right" items={[outgoing.main]} move={move} />}
      <Arm position="top" items={incoming.rest} move={move} />
      <Arm position="bottom" items={outgoing.rest} move={move} />
    </div>
  );
}
