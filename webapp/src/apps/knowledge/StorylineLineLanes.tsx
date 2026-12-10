// webapp/src/apps/knowledge/StorylineLineLanes.tsx
// 故事线工作区 · 线级泳道视图：泳道维度可切换（证据类型 / 会议分组），点 = 成员按日期排布
// 视觉语言与全库泳道一致（月份刻度、同高泳道）；诚实设计：无日期成员进「未标注日期」行，不假装有位置
// 两种维度下点的颜色都按证据类型，维度只决定「横条怎么分」
// 交互：悬停点即时显示事件卡；点击点（或键盘回车）在图下展开详情面板，同日重叠的点一并列出；
// 点击泳道名列出该道全部成员；面板里每条可跳到节点详情（onOpenNode）
import { useCallback, useEffect, useMemo, useState } from 'react';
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
const UNDATED_COLOR = 'var(--kb-ink-4, #B4BCC4)';

export type LaneDimension = 'kind' | 'scope';
/** 分组维度只认项目 / 相关方（服务端已排除旧主题容器）；没有分组的成员落「未标注分组」，不回退到旧主题 */
type GroupKind = 'project' | 'client';
const GROUP_KIND_LABEL: Record<GroupKind, string> = { project: '项目', client: '相关方' };
const NO_SCOPE_LABEL = '未标注分组';
const LANE_LABEL_MAX = 12;
/** 分组道名后面还要放「项目 / 相关方」标记，名字留短一些 */
const LANE_LABEL_MAX_GROUPED = 8;

function shortLabel(label: string, max = LANE_LABEL_MAX) {
  return label.length > max ? `${label.slice(0, max)}…` : label;
}

/** 分组维度：主分组 = scopeNames[0]（服务端固定：项目优先，其次相关方按名称），跨分组成员只落一条道，不重复计数。 */
function scopeLaneOf(m: StorylineMemberItem): { key: string; label: string; kind?: GroupKind } {
  const name = (m.scopeNames ?? [])[0]?.trim();
  if (!name) return { key: 'scope:none', label: NO_SCOPE_LABEL };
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
  member: StorylineMemberItem;
  x: number;
  r: number;
  undated: boolean;
}

interface Lane {
  key: string;
  label: string;
  /** 分组维度下泳道的分组类型；证据类型维度与未标注分组没有 */
  groupKind?: GroupKind;
  undated: boolean;
  dots: MemberDot[];
}

interface Layout {
  lanes: Lane[];
  height: number;
  ticks: { x: number; label: string }[];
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
  const order = ['document', 'meeting_question', 'discussion', 'meeting_signal'];

  const lanes: Lane[] = [];
  let t0 = 0;
  let t1 = 0;
  if (dated.length > 0) {
    const times = dated.map((m) => Date.parse(m.at as string));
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

    if (laneBy === 'scope') {
      const groups = new Map<string, { label: string; kind?: GroupKind; list: StorylineMemberItem[] }>();
      for (const m of dated) {
        const { key, label: laneLabel, kind } = scopeLaneOf(m);
        const group = groups.get(key) ?? { label: laneLabel, kind, list: [] };
        group.list.push(m);
        groups.set(key, group);
      }
      // 未标注分组永远排最后；其余先项目后相关方，同类按成员数降序、同数按名称
      const rank = (g: { label: string; kind?: GroupKind }) =>
        g.label === NO_SCOPE_LABEL ? 2 : g.kind === 'project' ? 0 : 1;
      const ordered = [...groups.entries()].sort(
        ([, a], [, b]) =>
          rank(a) - rank(b) ||
          b.list.length - a.list.length ||
          (a.label < b.label ? -1 : a.label > b.label ? 1 : 0),
      );
      for (const [key, group] of ordered) {
        lanes.push({
          key,
          label: group.label,
          groupKind: group.kind,
          undated: false,
          dots: group.list.map((m) => ({
            member: m,
            x: xOf(m.at as string),
            r: m.pinned ? 6 : 5,
            undated: false,
          })),
        });
      }
    } else {
      // 一类一道；会议信号按子类型各占一道（决议 / 承诺…），避免同一道里混着不同子类型却只用一个名字
      const laneKeyOf = (m: StorylineMemberItem) =>
        m.kind === 'meeting_signal' ? `meeting_signal:${m.signalType ?? ''}` : m.kind;
      const known = new Set(order);
      const groups = new Map<string, StorylineMemberItem[]>();
      for (const m of dated) {
        if (!known.has(m.kind)) continue;
        const key = laneKeyOf(m);
        groups.set(key, [...(groups.get(key) ?? []), m]);
      }
      const rankOf = (key: string) => {
        const i = order.indexOf(key.split(':')[0]);
        return i < 0 ? order.length : i;
      };
      for (const [key, list] of [...groups.entries()].sort((a, b) => rankOf(a[0]) - rankOf(b[0]))) {
        lanes.push({
          key,
          label: sourceKindLabel(list[0].kind, list[0].signalType),
          undated: false,
          dots: list.map((m) => ({
            member: m,
            x: xOf(m.at as string),
            r: m.pinned ? 6 : 5,
            undated: false,
          })),
        });
      }
      // 类型混杂兜底（未来新增 kind 不至于丢点）
      const rest = dated.filter((m) => !known.has(m.kind));
      if (rest.length > 0) {
        lanes.push({
          key: 'other',
          label: '其他',
          undated: false,
          dots: rest.map((m) => ({ member: m, x: xOf(m.at as string), r: 5, undated: false })),
        });
      }
    }
  }

  if (undated.length > 0) {
    // 无日期成员：灰点沿行均匀铺开（装饰位，不代表时间），title 注明待补
    const span = RIGHT - LEFT;
    lanes.push({
      key: 'undated',
      label: '未标注日期',
      undated: true,
      dots: undated.map((m, i) => ({
        member: m,
        x: LEFT + (undated.length === 1 ? span / 2 : (span * i) / (undated.length - 1)),
        r: 4.5,
        undated: true,
      })),
    });
  }

  const height = lanes.length * (LANE_HEIGHT + LANE_GAP) + AXIS_HEIGHT + (lanes.length > 0 ? 20 : 0);
  return { lanes, height, ticks: dated.length > 0 ? buildTicksStatic(lanes) : [] };

  function buildTicksStatic(_: Lane[]): { x: number; label: string }[] {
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

/** 同一泳道里与 x 相距不超过 px（viewBox 坐标）的点：同日 / 相邻几天的点画出来会叠在一起，点击时一并列出 */
export const CLUSTER_PX = 8;
export function dotsNear(lane: Pick<Lane, 'dots'>, x: number, px = CLUSTER_PX): StorylineMemberItem[] {
  return lane.dots.filter((d) => Math.abs(d.x - x) <= px).map((d) => d.member);
}

function byDate(a: StorylineMemberItem, b: StorylineMemberItem) {
  const x = a.at ?? '9999';
  const y = b.at ?? '9999';
  return x < y ? -1 : x > y ? 1 : 0;
}

const memberKey = (m: StorylineMemberItem) => `${m.kind}:${m.id}`;
const day = (at?: string | null) => (at ? at.slice(0, 10) : '待补日期');

function scopeText(m: StorylineMemberItem) {
  return scopeHint(m).replace(/^ · /, '');
}

interface Selection {
  heading: string;
  items: StorylineMemberItem[];
}

interface Hover {
  member: StorylineMemberItem;
  x: number;
  y: number;
}

function dotColor(m: StorylineMemberItem, undated: boolean) {
  return undated ? UNDATED_COLOR : KIND_COLOR[m.kind] ?? 'var(--kb-indigo, #395B8A)';
}

export function StorylineLineLanes({
  label,
  members,
  laneBy = 'kind',
  onOpenNode,
}: {
  label: string;
  members: readonly StorylineMemberItem[];
  laneBy?: LaneDimension;
  /** 打开成员的节点详情；不传时面板只展示不跳转 */
  onOpenNode?: (kind: string, id: string) => void;
}) {
  const layout = useMemo(() => buildLayout(label, members, laneBy), [label, members, laneBy]);
  const datedCount = members.filter((m) => m.at).length;
  const undatedCount = members.length - datedCount;
  const [hover, setHover] = useState<Hover | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);

  // 换线 / 换维度后旧选择不再对应图上的点
  useEffect(() => {
    setSelection(null);
    setHover(null);
  }, [label, members, laneBy]);

  const selectDot = useCallback((lane: Lane, d: MemberDot) => {
    const items = (lane.undated ? [d.member] : dotsNear(lane, d.x)).sort(byDate);
    const days = [...new Set(items.map((m) => day(m.at)))];
    const when = days.length === 1 ? days[0] : `${days[0]} ～ ${days[days.length - 1]}`;
    setSelection({ heading: `${shortLabel(lane.label, 16)} · ${when} · ${items.length} 条`, items });
  }, []);

  const selectLane = useCallback((lane: Lane) => {
    setSelection({
      heading: `${lane.label} · 全部 ${lane.dots.length} 条`,
      items: lane.dots.map((d) => d.member).sort(byDate),
    });
  }, []);

  const selectedKeys = useMemo(() => new Set((selection?.items ?? []).map(memberKey)), [selection]);

  if (members.length === 0) {
    return (
      <div style={{ padding: '28px 0', textAlign: 'center', fontSize: 13, color: 'var(--kb-ink-3, #6b7280)' }}>
        本线暂无证据成员，泳道将在成员入库后生长。
      </div>
    );
  }

  const onKey = (run: () => void) => (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      run();
    } else if (e.key === 'Escape') {
      setSelection(null);
    }
  };

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
        <h3 style={{ margin: 0, fontFamily: 'var(--kb-font-serif, Georgia, serif)', fontSize: 16 }}>{label} · 泳道</h3>
        <span style={{ fontSize: 11.5, color: 'var(--kb-ink-3, #6b7280)' }}>
          {members.length} 份证据 · {datedCount} 份已标注日期
          {undatedCount > 0 ? ` · ${undatedCount} 份待补日期` : ''}
          {' · 点击圆点或泳道名查看事件'}
        </span>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <div style={{ position: 'relative', minWidth: 620 }}>
          <svg
            viewBox={`0 0 ${WIDTH} ${layout.height}`}
            style={{ width: '100%', display: 'block' }}
            role="img"
            aria-label={`${label} 线级泳道：泳道为${laneBy === 'scope' ? '会议分组（项目 / 相关方）' : '证据类型'}，点为成员按日期排布`}
            onMouseLeave={() => setHover(null)}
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
              const cy = yTop + LANE_HEIGHT / 2;
              const nameMax = lane.groupKind ? LANE_LABEL_MAX_GROUPED : LANE_LABEL_MAX;
              return (
                <g key={lane.key}>
                  <rect x={0} y={yTop} width={WIDTH} height={LANE_HEIGHT} fill={li % 2 === 0 ? 'var(--kb-surface-2, #F7F4EC)' : 'transparent'} />
                  <line x1={LEFT} y1={cy} x2={RIGHT} y2={cy} stroke="var(--kb-line, #E4E0D5)" strokeWidth={1} />
                  <text
                    x={LEFT - 10}
                    y={cy + 4}
                    textAnchor="end"
                    fontSize={12}
                    fill={lane.undated ? UNDATED_COLOR : 'var(--kb-ink-2, #3B4046)'}
                    style={{ cursor: 'pointer' }}
                    role="button"
                    tabIndex={0}
                    aria-label={`列出「${lane.label}」全部 ${lane.dots.length} 条`}
                    data-lane={lane.key}
                    onClick={() => selectLane(lane)}
                    onKeyDown={onKey(() => selectLane(lane))}
                  >
                    {shortLabel(lane.label, nameMax)}
                    {lane.label.length > nameMax ? <title>{lane.label}</title> : null}
                    {lane.groupKind ? (
                      <tspan dx={4} fontSize={10.5} fill="var(--kb-ink-4, #B4BCC4)">
                        {GROUP_KIND_LABEL[lane.groupKind]}
                      </tspan>
                    ) : null}
                    <tspan fill="var(--kb-ink-4, #B4BCC4)"> {lane.dots.length}</tspan>
                  </text>
                  {lane.dots.map((d, di) => {
                    const selected = selectedKeys.has(memberKey(d.member));
                    return (
                      <g key={`${lane.key}-${di}`}>
                        <circle
                          cx={d.x}
                          cy={cy}
                          r={d.r}
                          fill={dotColor(d.member, lane.undated)}
                          fillOpacity={d.undated ? 0.55 : 0.85}
                          stroke={selected ? 'var(--kb-ink, #1F2328)' : d.member.pinned && !d.undated ? 'var(--kb-accent, #C25E3B)' : 'none'}
                          strokeWidth={selected ? 2 : d.member.pinned ? 2 : 0}
                          pointerEvents="none"
                        >
                          <title>
                            {`${d.member.title ?? d.member.id}${d.member.at ? ` · ${d.member.at.slice(0, 10)}` : ' · 待补日期'}${d.member.pinned ? ' · 已置顶' : ''}${scopeHint(d.member)}`}
                          </title>
                        </circle>
                        {/* 透明的大命中区：圆点只有 5px，手机上点不中 */}
                        <circle
                          cx={d.x}
                          cy={cy}
                          r={11}
                          fill="transparent"
                          style={{ cursor: 'pointer', outline: 'none' }}
                          role="button"
                          tabIndex={0}
                          aria-label={`${d.member.title ?? d.member.id} · ${day(d.member.at)}`}
                          data-member={memberKey(d.member)}
                          onMouseEnter={() => setHover({ member: d.member, x: d.x, y: cy })}
                          onFocus={() => setHover({ member: d.member, x: d.x, y: cy })}
                          onBlur={() => setHover(null)}
                          onClick={() => selectDot(lane, d)}
                          onKeyDown={onKey(() => selectDot(lane, d))}
                        />
                      </g>
                    );
                  })}
                </g>
              );
            })}
            {datedCount === 0 && (
              <text x={LEFT} y={8} fontSize={11.5} fill="var(--kb-ink-3, #8A94A0)">
                本线成员均未标注日期，补齐后即可按时间展开
              </text>
            )}
          </svg>
          {hover ? <HoverCard hover={hover} height={layout.height} /> : null}
        </div>
      </div>
      {selection ? (
        <SelectionPanel selection={selection} onClose={() => setSelection(null)} onOpenNode={onOpenNode} />
      ) : null}
    </div>
  );
}

/** 悬停卡：即时显示（原生 title 要等一秒且手机上没有）；靠右的点卡片向左展开，最上一道的卡片放到点下方 */
function HoverCard({ hover, height }: { hover: Hover; height: number }) {
  const { member: m, x, y } = hover;
  const right = x > WIDTH * 0.7;
  const below = y < LANE_HEIGHT * 1.5;
  const scope = scopeText(m);
  return (
    <div
      role="tooltip"
      style={{
        position: 'absolute',
        left: `${(x / WIDTH) * 100}%`,
        top: `${(y / height) * 100}%`,
        transform: `translate(${right ? 'calc(-100% + 12px)' : '-12px'}, ${below ? '14px' : 'calc(-100% - 14px)'})`,
        maxWidth: 300,
        width: 'max-content',
        pointerEvents: 'none',
        background: 'var(--kb-surface, #fff)',
        border: '1px solid var(--kb-line, #E4E0D5)',
        borderRadius: 8,
        boxShadow: '0 4px 14px rgba(0,0,0,0.12)',
        padding: '7px 10px',
        fontSize: 12,
        lineHeight: 1.5,
        color: 'var(--kb-ink, #1F2328)',
        zIndex: 2,
      }}
    >
      <div style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>
        {sourceKindLabel(m.kind, m.signalType)} · {day(m.at)}
        {m.pinned ? ' · 已置顶' : ''}
      </div>
      <div style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{m.title || m.id}</div>
      {scope ? <div style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>{scope}</div> : null}
    </div>
  );
}

/** 图下的详情面板：选中点（含同日重叠点）或整条泳道的成员，按日期排；每条可打开节点详情 */
function SelectionPanel({
  selection,
  onClose,
  onOpenNode,
}: {
  selection: Selection;
  onClose: () => void;
  onOpenNode?: (kind: string, id: string) => void;
}) {
  return (
    <div
      role="region"
      aria-label="选中的事件"
      style={{ marginTop: 10, borderTop: '1px solid var(--kb-line, #E4E0D5)', paddingTop: 8 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
        <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--kb-ink-2, #3B4046)' }}>{selection.heading}</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭"
          style={{ border: 'none', background: 'none', cursor: 'pointer', fontSize: 14, color: 'var(--kb-ink-3, #6b7280)', padding: '0 4px' }}
        >
          ×
        </button>
      </div>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: 320, overflowY: 'auto' }}>
        {selection.items.map((m) => {
          const scope = scopeText(m);
          return (
            <li
              key={memberKey(m)}
              style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '6px 0', borderBottom: '1px solid var(--kb-line-soft, #EFECE4)' }}
            >
              <span
                aria-hidden
                style={{ flex: '0 0 auto', width: 8, height: 8, borderRadius: 4, marginTop: 6, background: dotColor(m, !m.at) }}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>
                  {sourceKindLabel(m.kind, m.signalType)} · {day(m.at)}
                  {m.pinned ? ' · 已置顶' : ''}
                  {scope ? ` · ${scope}` : ''}
                </div>
                <div style={{ fontSize: 13, lineHeight: 1.5, color: 'var(--kb-ink, #1F2328)', overflowWrap: 'anywhere' }}>{m.title || m.id}</div>
              </div>
              {onOpenNode ? (
                <button
                  type="button"
                  onClick={() => onOpenNode(m.kind, m.id)}
                  style={{
                    flex: '0 0 auto',
                    fontSize: 11.5,
                    padding: '2px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--kb-line, #E4E0D5)',
                    background: 'transparent',
                    color: 'var(--kb-ink-2, #3B4046)',
                    cursor: 'pointer',
                  }}
                >
                  详情 →
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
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
