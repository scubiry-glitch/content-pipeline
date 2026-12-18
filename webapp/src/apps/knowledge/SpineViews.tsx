import { useState } from 'react';
import { CalendarDays, GitBranch, Rows3, X } from 'lucide-react';
import { EvolutionMap } from './EvolutionMap';
import { CausalSpine, type CausalSpineProps } from './CausalSpine';
import { LaneDimensionSwitch, StorylineLineLanes, type LaneDimension } from './StorylineLineLanes';

const modes = [
  ['timeline', '时间线', CalendarDays],
  ['causal', '因果图', GitBranch],
  ['lanes', '泳道图', Rows3],
] as const;
export type SpineMode = typeof modes[number][0];

export function spineMode(value: string | null): SpineMode | undefined {
  return modes.find(([id]) => id === value)?.[0];
}

export function savedMode(): SpineMode {
  try { return spineMode(localStorage.getItem('kb_spine_view')) ?? 'timeline'; }
  catch { return 'timeline'; }
}

type Props = Omit<CausalSpineProps, 'mode' | 'selectedKey' | 'onSelectEvent'> & { mode: SpineMode; onChange: (mode: SpineMode) => void };

export function SpineViews({ mode, onChange, ...spine }: Props) {
  const [laneBy, setLaneBy] = useState<LaneDimension>(() => {
    try {
      const saved = localStorage.getItem('kb_lane_by');
      return saved === 'scope' || saved === 'owner' ? saved : 'kind';
    } catch { return 'kind'; }
  });
  const [selected, select] = useState<string | null>(null);
  const members = spine.displayMembers ?? spine.detail.members;
  const rich = spine.richDetail;
  const map = mode === 'causal' && rich?.causality?.evolution;
  // 时间线与泳道会合并重复项。只把高亮投影到代表行，原文定位始终使用原事件。
  const rep = selected && members.find(m => m.merged?.foldedKeys?.includes(selected));
  const displayKey = rep ? rep.kind + ':' + rep.id : selected;
  const event = selected ? spine.detail.members.find(m => m.kind + ':' + m.id === selected) : undefined;
  return (
    <>
      <div className="kb-spine-tools">
        {mode === 'lanes' && <LaneDimensionSwitch value={laneBy} onChange={next => {
          setLaneBy(next);
          try { localStorage.setItem('kb_lane_by', next); } catch { /* 本次有效 */ }
        }} />}
        <div role="group" aria-label="脉络视图" className="kb-spine-modes">
          {modes.map(([id, label, Icon]) => (
            <button key={id} type="button" aria-label={label} aria-pressed={mode === id}
              onClick={() => { if (id !== mode) onChange(id); }}>
              <Icon size={14} aria-hidden />{label}
            </button>
          ))}
        </div>
      </div>
      {event && !map && <div className="kb-spine-selection">
        <button type="button" title={event.title || event.id} onClick={() => spine.onOpenNode?.(event.kind, event.id)}>
          {event.at?.slice(0, 10)} {event.title || event.id}
        </button>
        <button type="button" aria-label="取消选中事件" onClick={() => select(null)}><X size={14} /></button>
      </div>}
      {mode === 'lanes'
        ? <StorylineLineLanes label={spine.detail.label} members={members} laneBy={laneBy}
            selectedKey={displayKey} onSelectEvent={select} onOpenNode={spine.onOpenNode} />
        : map && rich ? <EvolutionMap members={rich.members} evolution={map} onOpenNode={spine.onOpenNode}
            steps={rich.causality.steps} selectedKey={selected} onSelect={select} />
        : <CausalSpine {...spine} mode={mode} selectedKey={displayKey} onSelectEvent={select} />}
    </>
  );
}
