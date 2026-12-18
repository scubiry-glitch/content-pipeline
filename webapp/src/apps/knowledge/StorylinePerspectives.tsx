import { Link, useSearchParams } from 'react-router-dom';
import { meetingTranscriptTurnLink } from '../../shared/appLinks';
import type { Basis, Card, Lens, Perspective } from './storiesApi';

const labels = { index: '索引', discovery: '发现', leads: '线索' };
const phase = { active: '活跃', stalled: '停滞', history: '历史', completed: '已完成' };
const rel: Record<string, string> = {
  completes: '汇报完成',
  progresses: '汇报进展',
  cancels: '汇报取消',
  confirms: '证实假设',
  falsifies: '证伪假设',
  resolves: '解决问题',
  re_raises: '问题重提',
  supersedes: '决定更替',
  based_on: '决策依据',
  reaffirms: '重申决定',
  reuses: '引用判断',
  validates: '验证备选',
  invalidates: '排除备选',
  implements: '落实决定',
  blocks: '阻塞',
  underpins: '支撑',
  contested_by: '分歧',
  rejected_at: '否决备选',
  abstracted_from: '提炼判断',
};
export function LensControls({
  lens,
  counts,
  basis,
  outside,
}: {
  lens: Lens;
  counts: Record<Lens, number>;
  basis?: Basis;
  outside: boolean;
}) {
  const [params, setParams] = useSearchParams();
  function choose(next: Lens, filter?: Basis) {
    const p = new URLSearchParams(params);
    p.set('lens', next);
    if (filter) p.set('basis', filter);
    else p.delete('basis');
    setParams(p);
  }
  return (
    <div className="kb-lenses">
      <div className="kb-lens-switch" role="group" aria-label="故事线视角">
        {(['index', 'discovery', 'leads'] as const).map((k) => (
          <button
            type="button"
            key={k}
            aria-label={labels[k]}
            aria-pressed={lens === k}
            onClick={() => choose(k)}
          >
            {labels[k]} <span>{counts[k]}</span>
          </button>
        ))}
      </div>
      {lens === 'discovery' ? (
        <div className="kb-lens-filter" role="group" aria-label="发现依据">
          {([undefined, 'change', 'recurring'] as const).map((k) => (
            <button
              key={k ?? 'all'}
              type="button"
              aria-pressed={basis === k}
              onClick={() => choose('discovery', k)}
            >
              {k === 'change' ? '跨会变化' : k === 'recurring' ? '持续讨论' : '全部'}
            </button>
          ))}
        </div>
      ) : (
        <small>{lens === 'index' ? '按主体、议题和已确认目标跟踪。' : '证据待核实，不计入跨会变化。'}</small>
      )}
      {outside && <small role="status">当前阅读的故事线不在此列表中。</small>}
    </div>
  );
}

function why(view: Perspective) {
  if (view.event) return rel[view.event.rel] ?? '跨会变化';
  if (view.quality === 'recurring') return view.workMeetings + ' 场独立会议有相关决定或承诺';
  return '待核线索';
}
export function DiscoveryList({
  cards,
  selected,
  onSelect,
}: {
  cards: Card[];
  selected: string | null;
  onSelect: (key: string) => void;
}) {
  return (
    <div className="kb-story-tree">
      {cards.map((card) => {
        const v = card.perspective!;
        return (
          <button
            key={card.key}
            type="button"
            className="kb-tree-row kb-discovery-row"
            data-story-key={card.key}
            aria-current={selected === card.key ? 'true' : undefined}
            onClick={() => onSelect(card.key)}
          >
            <span className="kb-story-name">{card.label}</span>
            <small>
              <span>
                {v.quality === 'recurring' ? `持续讨论 · ${v.workMeetings} 场` : why(v)}
                {v.indexed ? ' · 已入索引' : ''}
              </span>
              {v.lastChange && <time dateTime={v.lastChange}>{v.lastChange.slice(0, 10)}</time>}
            </small>
          </button>
        );
      })}
    </div>
  );
}

export function PerspectiveEvidence({
  view,
  onSelect,
}: {
  view: Perspective;
  onSelect: (key: string) => void;
}) {
  const e = view.event;
  return (
    <div className="kb-line-evidence">
      <span>
        {phase[view.phase]} · {view.indexed ? '已入索引' : '自动发现'}
        {view.quality === 'lead' && view.indexed ? '' : ' · ' + why(view)}
      </span>
      {e && (
        <>
          {' '}
          ·{' '}
          <Link to={meetingTranscriptTurnLink(e.meetingId, e.turn)}>
            {e.at.slice(0, 10)} 原话 #{e.turn}
          </Link>
        </>
      )}
      {view.quality === 'recurring' && (
        <div>
          同一工作对象反复出现，尚无明确的跨会变化记录。
          {view.examples.map((x, i) => (
            <Link key={x.meetingId} to={meetingTranscriptTurnLink(x.meetingId, x.turn)}>
              {' '}
              会议 {i + 1} 原话 #{x.turn}
            </Link>
          ))}
        </div>
      )}
      {view.related.length > 0 && (
        <details>
          <summary>直接关联 · {view.related.length}</summary>
          {view.related.map((r) => (
            <div className="kb-related-line" key={JSON.stringify([r.key, r.rel, r.direction])}>
              <button type="button" onClick={() => onSelect(r.key)}>
                {r.direction === 'prior' ? '前序' : r.direction === 'next' ? '后续' : '同场'} ·{' '}
                {rel[r.rel] ?? '关联'} · {r.label}
              </button>
              <Link to={meetingTranscriptTurnLink(r.meetingId, r.turn)}>原话 #{r.turn}</Link>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
