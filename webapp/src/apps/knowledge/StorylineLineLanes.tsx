// webapp/src/apps/knowledge/StorylineLineLanes.tsx
// 故事线工作区 · 线级泳道视图：泳道维度可切换（证据类型 / 会议分组），点 = 成员按日期排布
// 视觉语言与全库泳道一致（月份刻度、同高泳道）；诚实设计：没有日期、没有分组的成员不占泳道，只在标题行计数
// 同一天落在同一道的成员叠成一个点并标出条数；两种维度下点的颜色都按证据类型，维度只决定「横条怎么分」
import { useMemo } from 'react';
import type { StorylineMemberItem } from './storylinesModel';
import { sourceKindLabel } from './sourceKinds';

const WIDTH = 960;
const LEFT = 148;
const RIGHT = WIDTH - 16;
const AXIS_HEIGHT = 26;
const LANE_HEIGHT = 32;
const LANE_GAP = 4;
const PADDING_DAYS = 15;

const KIND_COLOR: Record<string, string> = {
  document: 'var(--kb-indigo, #395B8A)',
  meeting_question: 'var(--kb-amber, #B87B22)',
  discussion: 'var(--kb-sage, #4F7A65)',
  meeting_signal: 'var(--kb-rose, #9f1239)',
};

export type LaneDimension = 'kind' | 'scope';
/** 分组维度只认项目 / 相关方（服务端已排除旧主题容器）；没有分组的成员落「未标注分组」，不回退到旧主题 */
type GroupKind = 'project' | 'client';
const GROUP_KIND_LABEL: Record<GroupKind, string> = { project: '项目', client: '相关方' };
/** 没有分组的成员不单独成道：分组维度下它们只在标题行计数 */
const NO_SCOPE_KEY = 'scope:none';
/** 分组维度下，点数不超过这个数的道合并成「其他分组」 */
const SMALL_LANE_MAX = 3;
const OTHER_SCOPE_LABEL = '其他分组';
const LANE_LABEL_MAX = 12;
/** 分组道名后面还要放「项目 / 相关方」标记，名字留短一些 */
const LANE_LABEL_MAX_GROUPED = 8;

function shortLabel(label: string, max = LANE_LABEL_MAX) {
  return label.length > max ? `${label.slice(0, max)}…` : label;
}

/** 分组维度：主分组 = scopeNames[0]（服务端固定：项目优先，其次相关方按名称），跨分组成员只落一条道，不重复计数。 */
function scopeLaneOf(m: StorylineMemberItem): { key: string; label: string; kind?: GroupKind } {
  const name = (m.scopeNames ?? [])[0]?.trim();
  if (!name) return { key: NO_SCOPE_KEY, label: '' };
  const kind = (m.scopeKinds ?? [])[0];
  return { key: `scope:${kind ?? 'unknown'}:${name}`, label: name, kind };
}

/** tooltip 里逐个标明分组类型：项目：保租房、相关方：南京城市更新 */
function scopeHint(m: StorylineMemberItem) {
  const names = m.scopeNames ?? [];
  const kinds = m.scopeKinds ?? [];
  if (names.length === 0) return '';
  const tagged = names.map((name, i) => {
    const kind = kinds[i];
    return kind && GROUP_KIND_LABEL[kind] ? `${GROUP_KIND_LABEL[kind]}：${name}` : name;
  });
  return ` · ${tagged.join('、')}`;
}

interface MemberDot {
  /** 叠在这个点上的全部成员（同一天、同一道） */
  members: StorylineMemberItem[];
  /** 代表成员：叠放的第一个，决定点的颜色 */
  member: StorylineMemberItem;
  x: number;
  r: number;
}

interface Lane {
  key: string;
  label: string;
  /** 分组维度下泳道的分组类型；证据类型维度与「其他分组」没有 */
  groupKind?: GroupKind;
  /** 这条道上的成员数（同一天的成员叠成一个点，所以不等于点数） */
  count: number;
  /** 「其他分组」合并了哪些分组 */
  mergedFrom?: string[];
  dots: MemberDot[];
}

interface Layout {
  lanes: Lane[];
  height: number;
  ticks: { x: number; label: string }[];
  /** 有日期但没有分组、因而不占泳道的成员（只在分组维度下出现） */
  ungrouped: StorylineMemberItem[];
  /** 没有日期、因而不占泳道的成员 */
  undated: StorylineMemberItem[];
}

function monthLabel(d: Date): string {
  const m = d.getMonth() + 1;
  const y = d.getFullYear();
  return `${m}月${m === 1 ? `’${String(y).slice(2)}` : ''}`;
}

export function buildLayout(
  label: string,
  members: readonly StorylineMemberItem[],
  laneBy: LaneDimension = 'kind',
): Layout {
  const dated = members.filter((m) => m.at);
  const undated = members.filter((m) => !m.at);
  // 分组维度下没有分组的成员分不出该在哪一道：不占泳道，只在标题行计数；证据类型维度下人人都按类型分道
  const ungrouped = laneBy === 'scope' ? dated.filter((m) => scopeLaneOf(m).key === NO_SCOPE_KEY) : [];
  const placed = laneBy === 'scope' ? dated.filter((m) => scopeLaneOf(m).key !== NO_SCOPE_KEY) : dated;
  const order = ['document', 'meeting_question', 'discussion', 'meeting_signal'];

  const lanes: Lane[] = [];
  let t0 = 0;
  let t1 = 0;
  if (placed.length > 0) {
    const times = placed.map((m) => Date.parse(m.at as string));
    t0 = Math.min(...times) - PADDING_DAYS * 86400000;
    t1 = Math.max(...times) + PADDING_DAYS * 86400000;
    const xOf = (at: string) => LEFT + ((Date.parse(at) - t0) / (t1 - t0)) * (RIGHT - LEFT);

    const ticks: { x: number; label: string }[] = [];
    const cursor = new Date(t0);
    cursor.setDate(1);
    cursor.setMonth(cursor.getMonth() + 1);
    while (cursor.getTime() < t1) {
      ticks.push({ x: xOf(cursor.toISOString()), label: monthLabel(cursor) });
      cursor.setMonth(cursor.getMonth() + 1);
    }

    // 同一天落在同一道的成员叠成一个点：它们本来就画在同一处、互相遮住，叠起来并标出条数才看得出这里有几条
    const stack = (list: readonly StorylineMemberItem[]): MemberDot[] => {
      const byDay = new Map<string, StorylineMemberItem[]>();
      for (const m of list) {
        const day = (m.at as string).slice(0, 10);
        byDay.set(day, [...(byDay.get(day) ?? []), m]);
      }
      return [...byDay.values()].map((ms) => {
        const first = ms[0];
        return {
          members: ms,
          member: first,
          x: xOf(first.at as string),
          r: (ms.some((m) => m.pinned) ? 6 : 5) + Math.min(3, ms.length - 1),
        };
      });
    };

    if (laneBy === 'scope') {
      const groups = new Map<string, { label: string; kind?: GroupKind; list: StorylineMemberItem[] }>();
      for (const m of placed) {
        const { key, label: laneLabel, kind } = scopeLaneOf(m);
        const group = groups.get(key) ?? { label: laneLabel, kind, list: [] };
        group.list.push(m);
        groups.set(key, group);
      }
      // 先项目后相关方，同类按成员数降序、同数按名称
      const ordered = [...groups.entries()].sort(
        ([, a], [, b]) =>
          (a.kind === 'project' ? 0 : 1) - (b.kind === 'project' ? 0 : 1) ||
          b.list.length - a.list.length ||
          (a.label < b.label ? -1 : a.label > b.label ? 1 : 0),
      );
      // 点数不超过 3 的道合并成「其他分组」，免得满屏都是只有一两个点的道；但至少要留一条具名的道
      const big = ordered.filter(([, g]) => g.list.length > SMALL_LANE_MAX);
      const small = ordered.filter(([, g]) => g.list.length <= SMALL_LANE_MAX);
      const mergeSmall = big.length > 0 && small.length > 0;
      for (const [key, group] of mergeSmall ? big : ordered) {
        lanes.push({ key, label: group.label, groupKind: group.kind, count: group.list.length, dots: stack(group.list) });
      }
      if (mergeSmall) {
        const rest = small.flatMap(([, g]) => g.list);
        lanes.push({
          key: 'scope:other',
          label: OTHER_SCOPE_LABEL,
          groupKind: undefined,
          mergedFrom: small.map(([, g]) => g.label),
          count: rest.length,
          dots: stack(rest),
        });
      }
    } else {
      // 一类一道；会议信号按子类型各占一道（决议 / 承诺…），避免同一道里混着不同子类型却只用一个名字
      const laneKeyOf = (m: StorylineMemberItem) =>
        m.kind === 'meeting_signal' ? `meeting_signal:${m.signalType ?? ''}` : m.kind;
      const known = new Set(order);
      const groups = new Map<string, StorylineMemberItem[]>();
      const rest: StorylineMemberItem[] = [];
      for (const m of placed) {
        if (!known.has(m.kind)) {
          rest.push(m);
          continue;
        }
        const key = laneKeyOf(m);
        groups.set(key, [...(groups.get(key) ?? []), m]);
      }
      const rankOf = (key: string) => {
        const i = order.indexOf(key.split(':')[0]);
        return i < 0 ? order.length : i;
      };
      for (const [key, list] of [...groups.entries()].sort((a, b) => rankOf(a[0]) - rankOf(b[0]))) {
        lanes.push({ key, label: sourceKindLabel(list[0].kind, list[0].signalType), count: list.length, dots: stack(list) });
      }
      // 类型混杂兜底（未来新增 kind 不至于丢点）
      if (rest.length > 0) {
        lanes.push({ key: 'other', label: '其他', count: rest.length, dots: stack(rest) });
      }
    }
  }

  const height = lanes.length * (LANE_HEIGHT + LANE_GAP) + AXIS_HEIGHT + (lanes.length > 0 ? 20 : 0);
  return { lanes, height, ticks: placed.length > 0 ? buildTicksStatic() : [], ungrouped, undated };

  function buildTicksStatic(): { x: number; label: string }[] {
    const ticks: { x: number; label: string }[] = [];
    const cursor = new Date(t0);
    cursor.setDate(1);
    cursor.setMonth(cursor.getMonth() + 1);
    while (cursor.getTime() < t1) {
      const x = LEFT + ((cursor.getTime() - t0) / (t1 - t0)) * (RIGHT - LEFT);
      ticks.push({ x, label: monthLabel(cursor) });
      cursor.setMonth(cursor.getMonth() + 1);
    }
    return ticks;
  }
}

/** 点的 tooltip：叠在一起的成员逐行列出；折叠了重复或相似问法的在末尾注明 */
function dotTitle(dot: MemberDot): string {
  return dot.members
    .flatMap((m) => {
      const head = `${m.title ?? m.id}${m.at ? ` · ${m.at.slice(0, 10)}` : ' · 待补日期'}${m.pinned ? ' · 已置顶' : ''}${scopeHint(m)}`;
      const merged = m.merged;
      if (!merged || (merged.duplicates === 0 && merged.similar === 0)) return [head];
      const note = [
        merged.duplicates > 0 ? `已折叠 ${merged.duplicates} 条重复` : '',
        merged.similar > 0 ? `另有 ${merged.similar} 种相似问法` : '',
      ]
        .filter(Boolean)
        .join('、');
      return [`${head} · ${note}`, ...merged.variants.map((v) => `· ${v}`)];
    })
    .join('\n');
}

export function StorylineLineLanes({
  label,
  members,
  laneBy = 'kind',
}: {
  label: string;
  members: readonly StorylineMemberItem[];
  laneBy?: LaneDimension;
}) {
  const layout = useMemo(() => buildLayout(label, members, laneBy), [label, members, laneBy]);
  const undatedCount = layout.undated.length;
  const ungroupedCount = layout.ungrouped.length;
  const noteStyle = { padding: '28px 0', textAlign: 'center', fontSize: 13, color: 'var(--kb-ink-3, #6b7280)' } as const;

  if (members.length === 0) {
    return <div style={noteStyle}>本线暂无证据成员，泳道将在成员入库后生长。</div>;
  }
  if (layout.lanes.length === 0) {
    // 画不出任何一道时直接说明原因，不留一张空图
    return (
      <div style={noteStyle}>
        {ungroupedCount > 0
          ? `这条故事线有日期的 ${ungroupedCount} 份成员都没有分组，按「项目 / 相关方」分不出泳道，可以切换到「证据类型」查看。`
          : '本线成员均未标注日期，补齐后即可按时间展开。'}
      </div>
    );
  }

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
        <h3 style={{ margin: 0, fontFamily: 'var(--kb-font-serif, Georgia, serif)', fontSize: 16 }}>{label} · 泳道</h3>
        <span style={{ fontSize: 11.5, color: 'var(--kb-ink-3, #6b7280)' }}>
          {`${members.length} 份证据 · ${members.length - undatedCount} 份已标注日期${
            ungroupedCount > 0 ? ` · 未标注分组 ${ungroupedCount}` : ''
          }${undatedCount > 0 ? ` · 未标注日期 ${undatedCount}` : ''}`}
        </span>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <svg
          viewBox={`0 0 ${WIDTH} ${layout.height}`}
          style={{ width: '100%', minWidth: 620, display: 'block' }}
          role="img"
          aria-label={`${label} 线级泳道：泳道为${laneBy === 'scope' ? '会议分组（项目 / 相关方）' : '证据类型'}，点为成员按日期排布`}
        >
          {/* 月份刻度 */}
          {layout.ticks.map((t) => (
            <g key={`tick-${t.x}`}>
              <line x1={t.x} y1={0} x2={t.x} y2={layout.height - AXIS_HEIGHT} stroke="var(--kb-line, #E4E0D5)" strokeWidth={1} strokeDasharray="2 4" />
              <text x={t.x} y={layout.height - 8} textAnchor="middle" fontSize={10.5} fill="var(--kb-ink-3, #8A94A0)">
                {t.label}
              </text>
            </g>
          ))}
          {/* 泳道 */}
          {layout.lanes.map((lane, li) => {
            const yTop = li * (LANE_HEIGHT + LANE_GAP);
            const nameMax = lane.groupKind ? LANE_LABEL_MAX_GROUPED : LANE_LABEL_MAX;
            const laneTitle = lane.mergedFrom?.length
              ? `合并了 ${lane.mergedFrom.length} 个不超过 ${SMALL_LANE_MAX} 个点的分组：${lane.mergedFrom.join('、')}`
              : lane.label;
            return (
              <g key={lane.key}>
                <rect x={0} y={yTop} width={WIDTH} height={LANE_HEIGHT} fill={li % 2 === 0 ? 'var(--kb-surface-2, #F7F4EC)' : 'transparent'} />
                <line x1={LEFT} y1={yTop + LANE_HEIGHT / 2} x2={RIGHT} y2={yTop + LANE_HEIGHT / 2} stroke="var(--kb-line, #E4E0D5)" strokeWidth={1} />
                <text x={LEFT - 10} y={yTop + LANE_HEIGHT / 2 + 4} textAnchor="end" fontSize={12} fill="var(--kb-ink-2, #3B4046)">
                  {shortLabel(lane.label, nameMax)}
                  <title>{laneTitle}</title>
                  {lane.groupKind ? (
                    <tspan dx={4} fontSize={10.5} fill="var(--kb-ink-4, #B4BCC4)">
                      {GROUP_KIND_LABEL[lane.groupKind]}
                    </tspan>
                  ) : null}
                  <tspan fill="var(--kb-ink-4, #B4BCC4)"> {lane.count}</tspan>
                </text>
                {lane.dots.map((d, di) => {
                  const cy = yTop + LANE_HEIGHT / 2;
                  const badgeLeft = d.x > RIGHT - 44;
                  return (
                    <g key={`${lane.key}-${di}`}>
                      <circle
                        cx={d.x}
                        cy={cy}
                        r={d.r}
                        fill={KIND_COLOR[d.member.kind] ?? 'var(--kb-indigo, #395B8A)'}
                        fillOpacity={0.85}
                        stroke={d.members.some((m) => m.pinned) ? 'var(--kb-accent, #C25E3B)' : 'none'}
                        strokeWidth={2}
                      >
                        <title>{dotTitle(d)}</title>
                      </circle>
                      {d.members.length > 1 ? (
                        <text
                          x={badgeLeft ? d.x - d.r - 3 : d.x + d.r + 3}
                          y={cy + 3.5}
                          textAnchor={badgeLeft ? 'end' : 'start'}
                          fontSize={9.5}
                          fill="var(--kb-ink-3, #8A94A0)"
                        >
                          {`×${d.members.length}`}
                        </text>
                      ) : null}
                    </g>
                  );
                })}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

/** 泳道维度切换器：只决定横条怎么分，点的颜色始终按证据类型。 */
export function LaneDimensionSwitch({
  value,
  onChange,
}: {
  value: LaneDimension;
  onChange: (next: LaneDimension) => void;
}) {
  const options: Array<[LaneDimension, string]> = [
    ['kind', '证据类型'],
    ['scope', '项目 / 相关方'],
  ];
  return (
    <div role="group" aria-label="泳道维度" style={{ display: 'inline-flex', gap: 4 }}>
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          style={{
            fontSize: 11.5,
            padding: '2px 8px',
            borderRadius: 6,
            border: '1px solid var(--kb-line, #E4E0D5)',
            background: value === v ? 'var(--kb-surface-2, #F7F4EC)' : 'transparent',
            color: value === v ? 'var(--kb-ink-2, #3B4046)' : 'var(--kb-ink-3, #6b7280)',
            cursor: 'pointer',
          }}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
