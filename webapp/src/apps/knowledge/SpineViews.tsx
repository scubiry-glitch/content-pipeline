import { useMemo, useState } from 'react';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, GitBranch, Rows3, X } from 'lucide-react';
import { tidyStorylineMembers } from './storylineMembers';
import type { Evolution } from './storiesApi';
import { endpoints } from './evolutionPanorama';
import { relationLabels } from './StorylinePerspectives';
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
  initialAllTimeline?: boolean;
  mode: SpineMode;
  onChange: (mode: SpineMode) => void;
};

export function SpineViews({ mode, onChange, initialAllTimeline = false, ...spine }: Props) {
  const [laneBy, setLaneBy] = useState<LaneDimension>(() => {
    try {
      const saved = localStorage.getItem('kb_lane_by');
      return saved === 'scope' || saved === 'owner' ? saved : 'kind';
    } catch {
      return 'kind';
    }
  });
  const [explicit, setExplicit] = useState(false);
  const [scene, setScene] = useState<'line' | 'phase' | 'local'>(mode === 'causal' ? 'line' : 'phase');
  const [allTimeline, setAllTimeline] = useState(initialAllTimeline);
  const [choice, choose] = useState<string | null>();
  const rich = spine.richDetail;
  const model = rich?.causality?.evolution;
  const phases = model?.phases ?? [];
  // 阅读器与管理页使用相同的方向和原文关系。旧接口的时序边仅作兼容。
  const edges = useMemo(() => {
    if (!model) return spine.edges;
    return model.links.flatMap(link => {
      const { origin, destination } = endpoints(link);
      if (!destination) return [];
      return [{
        from: origin, to: destination, relLabel: relationLabels[link.rel] ?? '关联',
        days: null, confidence: 'relation' as const,
      }];
    });
  }, [model, spine.edges]);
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
    setExplicit(!!key);
    retain(current?.lead);
    choose(key);
  }
  const map = mode === 'causal' && model;
  const all = !!current && mode === 'timeline' && allTimeline && phases.length > 1;
  const ids = new Set(current?.ids.map(keyOf));
  const raw =
    current && !all ? spine.detail.members.filter((m) => ids.has(m.kind + ':' + m.id)) : spine.detail.members;
  // 跨阶段同题也要保留本段的原始事件，避免把高亮投射到另一阶段。
  const scoped =
    current && !all
      ? spine.displayMembers?.some((m) =>
          m.merged?.foldedKeys?.some((k) => ids.has(k) !== ids.has(m.kind + ':' + m.id)),
        )
        ? tidyStorylineMembers(raw)
        : (spine.displayMembers?.filter((m) => ids.has(m.kind + ':' + m.id)) ?? raw)
      : (spine.displayMembers ?? raw);
  // 全部模式逐段整理，跨段重复标题仍各自保留。日期待补交给时间线末尾的独立区域。
  const members = useMemo(() => {
    if (!all) return scoped;
    const rows = new Map(spine.detail.members.map((m) => [m.kind + ':' + m.id, m]));
    return phases.flatMap((p) =>
      tidyStorylineMembers(
        p.ids.flatMap((id) => {
          const key = keyOf(id);
          return key ? (rows.get(key) ?? []) : [];
        }),
      ),
    );
  }, [all, scoped, spine.detail.members, phases, byId]);
  const stages = all
    ? phases.flatMap((p) =>
        p.start
          ? [
              {
                name: p.name,
                at: p.start,
                eventIds: p.ids,
                summary: [period(p), p.reason, p.ids.length + ' 件事件'].filter(Boolean).join(' · '),
              },
            ]
          : [],
      )
    : current
      ? []
      : spine.stages;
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
      {current && (
        <PhaseHeader
          phases={phases}
          current={current}
          all={all || (mode === 'causal' && scene === 'line' && phases.length > 1)}
          showAll={
            phases.length < 2
              ? undefined
              : mode === 'timeline'
                ? () => setAllTimeline(true)
                : mode === 'causal'
                  ? () => setScene('line')
                  : undefined
          }
          move={(p) => {
            if (mode === 'timeline') setAllTimeline(false);
            if (mode === 'causal') setScene('phase');
            if (p !== current) {
              select(keyOf(p.lead));
              setExplicit(false);
            }
          }}
        />
      )}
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
          scene={scene}
          setScene={setScene}
          onOpenNode={spine.onOpenNode}
          selectedKey={selected ?? keyOf(current?.lead)}
          onSelect={select}
        />
      ) : (
        <CausalSpine
          {...spine}
          key={all ? 'all' : current?.lead}
          detail={{ ...spine.detail, members: raw }}
          displayMembers={members}
          edges={
            current && !all
              ? edges.filter((e) => current.ids.includes(e.from) && current.ids.includes(e.to))
              : edges
          }
          stages={stages}
          phasePreview={
            current && mode === 'timeline' ? { limit: 5, reveal: explicit ? displayKey : null } : undefined
          }
          mode={mode}
          selectedKey={displayKey}
          onSelectEvent={select}
        />
      )}
    </>
  );
}

type Phase = Evolution['phases'][number];
function period(p: Phase) {
  const start = p.start?.slice(0, 10),
    end = p.end?.slice(0, 10);
  return end && start !== end ? start + ' 至 ' + end : start;
}
function PhaseHeader({
  phases,
  current,
  move,
  all,
  showAll,
}: {
  phases: Phase[];
  current: Phase;
  move: (p: Phase) => void;
  all: boolean;
  showAll?: () => void;
}) {
  const index = phases.indexOf(current);
  const number = (i: number) => String(i + 1).padStart(2, '0');
  const id = all ? 'all' : (current.id ?? current.lead);
  const title = all ? '全部阶段' : current.name;
  const dated = phases.filter((p) => p.start);
  const count = phases.reduce((total, p) => total + p.ids.length, 0);
  return (
    <div className="em-heading" data-phase={id}>
      <div>
        <label title={title}>
          {!all && current.start && <small>阶段 {number(index)}</small>}
          <strong>{title}</strong>
          <ChevronDown size={15} />
          <select
            aria-label="选择业务阶段"
            value={id}
            onChange={(e) => {
              if (e.target.value === 'all') return showAll?.();
              const target = phases.find((p) => (p.id ?? p.lead) === e.target.value);
              if (target) move(target);
            }}
          >
            {showAll && <option value="all">全部阶段 · {count} 件</option>}
            {phases.map((p, i) => (
              <option key={p.id ?? p.lead} value={p.id ?? p.lead}>
                {p.start ? number(i) + ' · ' + p.start.slice(0, 10) + ' · ' : ''}
                {p.name.slice(0, 32)} · {p.ids.length} 件
              </option>
            ))}
          </select>
        </label>
        <div className="em-period">
          {all
            ? dated.length + ' 个阶段 · ' + count + ' 件事件'
            : [period(current), current.ids.length + ' 件事件', current.start && current.reason]
                .filter(Boolean)
                .join(' · ')}
        </div>
      </div>
      {all && (
        <button type="button" className="em-all" onClick={() => move(current)}>
          单阶段
        </button>
      )}
      {!all && phases.length > 1 && (
        <div className="em-pager">
          {showAll && (
            <button type="button" className="em-all" onClick={showAll}>
              全部阶段
            </button>
          )}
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
