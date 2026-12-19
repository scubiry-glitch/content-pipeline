import { ChevronDown } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { meetingTranscriptTurnLink } from '../../shared/appLinks';
import type { Basis, Lens, Perspective } from './storiesApi';

const choices = [
  ['index', '索引'], ['reading', '值得读'], ['discovery', '全部发现'], ['change', '跨会变化'],
  ['recurring', '持续讨论'], ['leads', '待核线索'],
] as const;
const phase = { active: '活跃', stalled: '停滞', history: '历史', completed: '已完成' };
export const relationLabels: Record<string, string> = {
  same_as: '同一事项',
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
export function StorylinePicker({ lens, basis, counts, basisCounts, readingCount }: {
  lens: Lens;
  basis?: Basis;
  basisCounts?: Record<Basis, number>;
  counts: Record<Exclude<Lens, 'reading'>, number>;
  readingCount?: number;
}) {
  const [params, setParams] = useSearchParams();
  const current = lens === 'discovery' && basis ? basis : lens;

  // 目录只做一次选择。跨会变化、持续讨论仍走发现接口的依据筛选。
  function choose(value: string) {
    const next = new URLSearchParams(params);
    if (value === 'reading') {
      for (const field of ['line','issue','ledger','version','tab']) next.delete(field);
    }
    if (value === 'change' || value === 'recurring') {
      next.set('lens', 'discovery');
      next.set('basis', value);
    } else {
      next.set('lens', value);
      next.delete('basis');
    }
    setParams(next);
  }

  return (
    <label className="kb-story-picker">
      <strong aria-hidden="true">{current === 'index' ? '故事线' : choices.find(([key]) => key === current)?.[1]}</strong>
      <ChevronDown size={16} aria-hidden="true" />
      <select aria-label="故事线视角" value={current} onChange={(e) => choose(e.target.value)}>
        {choices.map(([key, label]) => {
          if (key === 'reading' && readingCount == null) return null;
          const count = key === 'reading' ? readingCount : key === 'change' || key === 'recurring' ? basisCounts?.[key] : counts[key];
          return <option key={key} value={key}>{count == null ? label : `${label} · ${count} 条`}</option>;
        })}
      </select>
    </label>
  );
}

function why(view: Perspective) {
  if (view.event) return relationLabels[view.event.rel] ?? '跨会变化';
  if (view.quality === 'recurring') return view.workMeetings + ' 场独立会议有相关决定或承诺';
  return '待核线索';
}

export function perspectiveSummary(view: Perspective) {
  return [why(view), view.indexed && '已入索引', view.lastChange?.slice(0, 10)].filter(Boolean).join(' · ');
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
                {relationLabels[r.rel] ?? '关联'} · {r.label}
              </button>
              <Link to={meetingTranscriptTurnLink(r.meetingId, r.turn)}>原话 #{r.turn}</Link>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
