import { useMemo, useState } from 'react';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, GitBranch, Rows3, X } from 'lucide-react';
import { tidyStorylineMembers } from './storylineMembers';
import type { Evolution } from './storiesApi';
import { EvolutionMap } from './EvolutionMap';
import { CausalSpine, type CausalSpineProps } from './CausalSpine';
import { LaneDimensionSwitch, StorylineLineLanes, type LaneDimension } from './StorylineLineLanes';

const modes = [
  ['timeline', '时间线', CalendarDays],
  ['causal', '因果图', GitBranch],
  ['lanes', '泳道图', Rows3],
] as const;
export type SpineMode = (typeof modes)[number][0];

export function spineMode(value: string | null): SpineMode | undefined {
  return modes.find(([id]) => id === value)?.[0];
}

export function savedMode(): SpineMode {
  try {
    return spineMode(localStorage.getItem('kb_spine_view')) ?? 'timeline';
  } catch {
    return 'timeline';
  }
}

type Props = Omit<CausalSpineProps, 'mode' | 'selectedKey' | 'onSelectEvent'> & {
  mode: SpineMode;
  onChange: (mode: SpineMode) => void;
};

export function SpineViews({ mode, onChange, ...spine }: Props) {
  const [laneBy, setLaneBy] = useState<LaneDimension>(() => {
    try {
      const saved = localStorage.getItem('kb_lane_by');
      return saved === 'scope' || saved === 'owner' ? saved : 'kind';
    } catch {
      return 'kind';
    }
  });
  const [choice, choose] = useState<string | null>();
  const rich = spine.richDetail;
  const model = rich?.causality?.evolution;
  const phases = model?.phases ?? [];
  const byId = useMemo(() => new Map(rich?.members.map((m) => [m.key, m])), [rich]);
  const keyOf = (id?: string) => {
    const m = id && byId.get(id);
    return m ? m.kind + ':' + m.id : null;
  };
  const focus = model?.focus ?? phases[0]?.lead;
  const picked = rich?.members.find((m) => m.kind + ':' + m.id === choice);
  const active = picked?.key ?? focus;
  const phase = phases.find((p) => active && p.ids.includes(active));
  const [retained, retain] = useState<string>();
  const current = choice === null ? (phases.find((p) => p.lead === retained) ?? phase) : phase;
  const selected = choice === null ? null : (keyOf(active) ?? choice);
  function select(key: string | null) {
    retain(current?.lead);
    choose(key);
  }
  const map = mode === 'causal' && model;
  const ids = new Set(current?.ids.map(keyOf));
  const raw = current ? spine.detail.members.filter((m) => ids.has(m.kind + ':' + m.id)) : spine.detail.members;
  // 跨阶段同题也要保留本段的原始事件，避免把高亮投射到另一阶段。
  const members = current
    ? spine.displayMembers?.some((m) =>
        m.merged?.foldedKeys?.some((k) => ids.has(k) !== ids.has(m.kind + ':' + m.id)),
      )
      ? tidyStorylineMembers(raw)
      : (spine.displayMembers?.filter((m) => ids.has(m.kind + ':' + m.id)) ?? raw)
    : (spine.displayMembers ?? raw);
  // 时间线与泳道会合并重复项。只把高亮投影到代表行，原文定位始终使用原事件。
  const rep = selected && members.find((m) => m.merged?.foldedKeys?.includes(selected));
  const displayKey = rep ? rep.kind + ':' + rep.id : selected;
  const event = selected ? spine.detail.members.find((m) => m.kind + ':' + m.id === selected) : undefined;
  return (
    <>
      <div className="kb-spine-tools">
        {mode === 'lanes' && (
          <LaneDimensionSwitch
            value={laneBy}
            onChange={(next) => {
              setLaneBy(next);
              try {
                localStorage.setItem('kb_lane_by', next);
              } catch {
                /* 本次有效 */
              }
            }}
          />
        )}
        <div role="group" aria-label="脉络视图" className="kb-spine-modes">
          {modes.map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              aria-label={label}
              aria-pressed={mode === id}
              onClick={() => {
                if (id !== mode) onChange(id);
              }}
            >
              <Icon size={14} aria-hidden />
              {label}
            </button>
          ))}
        </div>
      </div>
      {current && <PhaseHeader phases={phases} current={current} move={(p) => select(keyOf(p.lead))} />}
      {event && !map && (
        <div className="kb-spine-selection">
          <button
            type="button"
            title={event.title || event.id}
            onClick={() => spine.onOpenNode?.(event.kind, event.id)}
          >
            {event.at?.slice(0, 10)} {event.title || event.id}
          </button>
          <button type="button" aria-label="取消选中事件" onClick={() => select(null)}>
            <X size={14} />
          </button>
        </div>
      )}
      {mode === 'lanes' ? (
        <StorylineLineLanes
          key={current?.lead}
          label={spine.detail.label}
          members={members}
          laneBy={laneBy}
          selectedKey={displayKey}
          onSelectEvent={select}
          onOpenNode={spine.onOpenNode}
        />
      ) : map && rich ? (
        <EvolutionMap
          members={rich.members}
          evolution={map}
          onOpenNode={spine.onOpenNode}
          selectedKey={selected ?? keyOf(current?.lead)}
          onSelect={select}
        />
      ) : (
        <CausalSpine
          {...spine}
          key={current?.lead}
          detail={{ ...spine.detail, members: raw }}
          displayMembers={members}
          edges={
            current
              ? spine.edges.filter((e) => current.ids.includes(e.from) && current.ids.includes(e.to))
              : spine.edges
          }
          stages={current ? [] : spine.stages}
          mode={mode}
          selectedKey={displayKey}
          onSelectEvent={select}
        />
      )}
    </>
  );
}

type Phase = Evolution['phases'][number];
function PhaseHeader({ phases, current, move }: { phases: Phase[]; current: Phase; move: (p: Phase) => void }) {
  const index = phases.indexOf(current);
  const number = (i: number) => String(i + 1).padStart(2, '0');
  const start = current.start?.slice(0, 10),
    end = current.end?.slice(0, 10);
  return (
    <div className="em-heading" data-phase={current.id ?? current.lead}>
      <div>
        <label title={current.name}>
          {start && <small>阶段 {number(index)}</small>}
          <strong>{current.name}</strong>
          <ChevronDown size={15} />
          <select
            aria-label="选择业务阶段"
            value={current.id ?? current.lead}
            onChange={(e) => move(phases[e.target.selectedIndex])}
          >
            {phases.map((p, i) => (
              <option key={p.id ?? p.lead} value={p.id ?? p.lead}>
                {p.start ? number(i) + ' · ' + p.start.slice(0, 10) + ' · ' : ''}
                {p.name.slice(0, 32)} · {p.ids.length} 件
              </option>
            ))}
          </select>
        </label>
        <div className="em-period">
          {start}
          {end && start !== end && ' 至 ' + end}
          {start && ' · '}
          {current.ids.length} 件事件{start && current.reason && ' · ' + current.reason}
        </div>
      </div>
      {phases.length > 1 && (
        <div className="em-pager">
          <button type="button" aria-label="上一阶段" disabled={!index} onClick={() => move(phases[index - 1])}>
            <ChevronLeft size={17} />
          </button>
          <button
            type="button"
            aria-label="下一阶段"
            disabled={index === phases.length - 1}
            onClick={() => move(phases[index + 1])}
          >
            <ChevronRight size={17} />
          </button>
        </div>
      )}
    </div>
  );
}
