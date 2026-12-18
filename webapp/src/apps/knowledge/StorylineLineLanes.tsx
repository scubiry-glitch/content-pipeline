// webapp/src/apps/knowledge/StorylineLineLanes.tsx
// 故事线工作区 · 线级泳道视图：泳道维度可切换（证据类型 / 项目与相关方 / 责任人），点 = 成员按日期排布
// 视觉语言与全库泳道一致（月份刻度、同高泳道）；诚实设计：没有日期、没有分组或责任人的成员不占泳道，只在标题行计数
// 证据类型维度按「作用」分层：材料 → 群讨论 → 问题（按战略 / 运营 / 治理 / 分析细分）→ 认识 → 行动
// 同一天落在同一道的成员叠成一个点并标出条数；三种维度下点的颜色都按证据类型、形状按信号子类型、空心实心按问题状态，
// 维度只决定「横条怎么分」
// 交互：悬停点即时显示事件卡；点击点（或键盘回车）在图下展开详情面板，同日重叠的点一并列出；
// 点击泳道名列出该道全部成员；面板里每条可跳到节点详情（onOpenNode）
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { StorylineMemberItem } from './storylinesModel';
import { sourceKindLabel } from './sourceKinds';
import { mergeNote } from './storylineMembers';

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

export type LaneDimension = 'kind' | 'scope' | 'owner';
/** 分组类维度：按成员自带的一个名字分道（会议分组 / 责任人）；证据类型维度不在此列 */
type GroupedDimension = Exclude<LaneDimension, 'kind'>;
/** 分组维度只认项目 / 相关方（服务端已排除旧主题容器）；没有分组的成员落「未标注分组」，不回退到旧主题 */
type GroupKind = 'project' | 'client';
const GROUP_KIND_LABEL: Record<GroupKind, string> = { project: '项目', client: '相关方' };
/** 没有分组 / 责任人的成员不单独成道：分组类维度下它们只在标题行计数 */
const NO_SCOPE_KEY = 'scope:none';
const NO_OWNER_KEY = 'owner:none';
/** 分组类维度下，点数不超过这个数的道合并成「其他…」 */
const SMALL_LANE_MAX = 3;
/** 责任人维度：按条数取前几名各占一道，其余合成「其他责任人」（责任人分布很散，按条数门槛只会剩一两道） */
export const OWNER_TOP_LANES = 5;
/** 高亮条里先列出前几名责任人，其余折叠在「更多」里 */
const FOCUS_CHIPS_VISIBLE = 8;
/** 分组类维度下缺的东西叫什么：未标注分组 / 未标注责任人 */
const MISSING_NOUN: Record<GroupedDimension, string> = { scope: '分组', owner: '责任人' };
const OTHER_LANE_LABEL: Record<GroupedDimension, string> = { scope: '其他分组', owner: '其他责任人' };
/** 维度切换器上的叫法 */
const DIMENSION_LABEL: Record<LaneDimension, string> = { kind: '证据类型', scope: '项目 / 相关方', owner: '责任人' };
const LANE_LABEL_MAX = 12;
/** 分组道名后面还要放「项目 / 相关方」标记，名字留短一些 */
const LANE_LABEL_MAX_GROUPED = 8;
/** 同一泳道里与点击处相距不超过这么多（viewBox 坐标）的点算作一组：同日 / 相邻几天的点画出来会叠在一起，点击时一并列出 */
export const CLUSTER_PX = 8;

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

/** 责任人维度：服务端只给具名责任人（说话人占位已剔除）；文档等没有责任人的成员不占泳道，只在标题行计数。 */
function ownerLaneOf(m: StorylineMemberItem): { key: string; label: string; kind?: GroupKind } {
  const name = m.ownerName?.trim();
  if (!name) return { key: NO_OWNER_KEY, label: '' };
  return { key: `owner:${name}`, label: name };
}

/** tooltip / 悬停卡 / 详情面板里的责任人：责任人：赵一濛 */
function ownerText(m: StorylineMemberItem) {
  return m.ownerName ? `责任人：${m.ownerName}` : '';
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

/** 悬停卡、详情面板里的分组文字：项目：保租房、相关方：南京城市更新 */
function scopeText(m: StorylineMemberItem) {
  return scopeHint(m).replace(/^ · /, '');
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
  /** 泳道名的说明（悬停泳道名时显示），例如合并了哪些问题分类 */
  title?: string;
  dots: MemberDot[];
}

interface Layout {
  lanes: Lane[];
  height: number;
  ticks: { x: number; label: string }[];
  /** 有日期但在当前维度下分不出该在哪一道的成员（没有分组 / 没有责任人；只在分组类维度下出现） */
  ungrouped: StorylineMemberItem[];
  /** 没有日期、因而不占泳道的成员 */
  undated: StorylineMemberItem[];
}

/** 证据类型维度：泳道 = 证据在故事里的作用；会议问题按分类细分，会议信号并成「认识」「行动」两道 */
const QUESTION_CATEGORY_LABEL: Record<string, string> = {
  strategic: '战略',
  operational: '运营',
  governance: '治理',
  analytical: '分析',
};
const QUESTION_ALL = { key: 'question:all', label: '会议问题' };
/** 没有分类的问题：单独存在时叫「会议问题」，与细分道并存时并进「问题 · 其他」 */
const QUESTION_NONE = 'question:none';
const QUESTION_OTHER = { key: 'question:other', label: '问题 · 其他' };
/** 认识：对局面的理解与判断；行动：已经拍板或承诺要做的事 */
const SIGNAL_ROLE: Record<string, 'insight' | 'action'> = {
  assumption: 'insight',
  tension: 'insight',
  judgment: 'insight',
  counterfactual: 'insight',
  decision: 'action',
  commitment: 'action',
};
/** 问题细分道点数不足这个数时合并，免得一条线里满是只有一两个点的分类道 */
const SMALL_ROLE_LANE_MIN = 3;
const ROLE_ORDER = [
  'material',
  'discussion',
  ...Object.keys(QUESTION_CATEGORY_LABEL).map((c) => `question:${c}`),
  QUESTION_NONE,
  QUESTION_OTHER.key,
  QUESTION_ALL.key,
  'insight',
  'action',
];

export function roleLaneOf(m: StorylineMemberItem): { key: string; label: string; title?: string } | null {
  switch (m.kind) {
    case 'document':
      return { key: 'material', label: '材料', title: '材料：文档' };
    case 'discussion':
      return { key: 'discussion', label: '群讨论' };
    case 'meeting_question': {
      const c = m.questionCategory ?? '';
      return QUESTION_CATEGORY_LABEL[c]
        ? { key: `question:${c}`, label: `问题 · ${QUESTION_CATEGORY_LABEL[c]}` }
        : { key: QUESTION_NONE, label: QUESTION_ALL.label };
    }
    case 'meeting_signal':
      return SIGNAL_ROLE[m.signalType ?? ''] === 'action'
        ? { key: 'action', label: '行动', title: '行动：决议、承诺' }
        : { key: 'insight', label: '认识', title: '认识：假设、张力、可复用判断、反事实' };
    default:
      return null;
  }
}

/** 问题状态画在圆点上：未决 / 已分派 = 空心，已解决 = 实心，反复出现 = 空心加外圈。非问题成员恒为实心。 */
export type DotFill = 'solid' | 'hollow' | 'chronic';
const STATUS_FILL: Record<string, DotFill> = { open: 'hollow', assigned: 'hollow', chronic: 'chronic', resolved: 'solid' };
const FILL_RANK: Record<DotFill, number> = { chronic: 0, hollow: 1, solid: 2 };
export function dotFillOf(members: readonly StorylineMemberItem[]): DotFill {
  // 叠放的点取最「没收口」的状态：同一天只要有一条未决，就不画成已解决
  let best: DotFill = 'solid';
  for (const m of members) {
    if (m.kind !== 'meeting_question') continue;
    const f = STATUS_FILL[m.questionStatus ?? ''] ?? 'hollow';
    if (FILL_RANK[f] < FILL_RANK[best]) best = f;
  }
  return best;
}
const STATUS_LABEL: Record<string, string> = { open: '未决', assigned: '已分派', chronic: '反复出现', resolved: '已解决' };

/** 会议信号子类型的圆点形状；其他成员是圆 */
export type DotShape = 'circle' | 'square' | 'diamond' | 'triangle' | 'triangleDown' | 'cross';
const SIGNAL_SHAPE: Record<string, DotShape> = {
  decision: 'square',
  commitment: 'diamond',
  assumption: 'triangle',
  tension: 'cross',
  counterfactual: 'triangleDown',
  judgment: 'circle',
};
export function dotShapeOf(m: StorylineMemberItem): DotShape {
  return m.kind === 'meeting_signal' ? SIGNAL_SHAPE[m.signalType ?? ''] ?? 'circle' : 'circle';
}
function shapePath(shape: DotShape, x: number, y: number, r: number): string {
  const k = r * 1.15;
  switch (shape) {
    case 'square':
      return `M${x - r * 0.9},${y - r * 0.9}h${r * 1.8}v${r * 1.8}h${-r * 1.8}Z`;
    case 'diamond':
      return `M${x},${y - k}L${x + k},${y}L${x},${y + k}L${x - k},${y}Z`;
    case 'triangle':
      return `M${x},${y - k}L${x + k},${y + k * 0.8}L${x - k},${y + k * 0.8}Z`;
    case 'triangleDown':
      return `M${x},${y + k}L${x + k},${y - k * 0.8}L${x - k},${y - k * 0.8}Z`;
    case 'cross': {
      const a = r * 0.38;
      return `M${x - a},${y - r}h${a * 2}v${r - a}h${r - a}v${a * 2}h${a - r}v${r - a}h${-a * 2}v${a - r}h${a - r}v${-a * 2}h${r - a}Z`;
    }
    default:
      return '';
  }
}
const SHAPE_GLYPH: Record<DotShape, string> = { circle: '●', square: '■', diamond: '◆', triangle: '▲', triangleDown: '▼', cross: '✚' };

/** 同一泳道里与 x 相距不超过 px（viewBox 坐标）的点上的全部成员：叠放在同一个点里的成员整组返回 */
export function dotsNear(
  lane: { dots: ReadonlyArray<{ x: number; member: StorylineMemberItem; members?: readonly StorylineMemberItem[] }> },
  x: number,
  px = CLUSTER_PX,
): StorylineMemberItem[] {
  return lane.dots.filter((d) => Math.abs(d.x - x) <= px).flatMap((d) => d.members ?? [d.member]);
}

function byDate(a: StorylineMemberItem, b: StorylineMemberItem) {
  const x = a.at ?? '9999';
  const y = b.at ?? '9999';
  return x < y ? -1 : x > y ? 1 : 0;
}

const memberKey = (m: StorylineMemberItem) => `${m.kind}:${m.id}`;
const day = (at?: string | null) => (at ? at.slice(0, 10) : '待补日期');

function dotColor(m: StorylineMemberItem) {
  return KIND_COLOR[m.kind] ?? 'var(--kb-indigo, #395B8A)';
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
  // 分组类维度（项目 / 相关方、责任人）下，分不出该在哪一道的成员不占泳道，只在标题行计数；证据类型维度下人人都按作用分道
  const grouped: GroupedDimension | null = laneBy === 'kind' ? null : laneBy;
  const laneOf = grouped === 'owner' ? ownerLaneOf : scopeLaneOf;
  const noLaneKey = grouped === 'owner' ? NO_OWNER_KEY : NO_SCOPE_KEY;
  const ungrouped = grouped ? dated.filter((m) => laneOf(m).key === noLaneKey) : [];
  const placed = grouped ? dated.filter((m) => laneOf(m).key !== noLaneKey) : dated;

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

    if (grouped) {
      const groups = new Map<string, { label: string; kind?: GroupKind; list: StorylineMemberItem[] }>();
      for (const m of placed) {
        const { key, label: laneLabel, kind } = laneOf(m);
        const group = groups.get(key) ?? { label: laneLabel, kind, list: [] };
        group.list.push(m);
        groups.set(key, group);
      }
      // 先项目后相关方（责任人维度没有这一层），同类按成员数降序、同数按名称
      const ordered = [...groups.entries()].sort(
        ([, a], [, b]) =>
          (a.kind === 'project' ? 0 : 1) - (b.kind === 'project' ? 0 : 1) ||
          b.list.length - a.list.length ||
          (a.label < b.label ? -1 : a.label > b.label ? 1 : 0),
      );
      // 分组维度：点数不超过 3 的道合并成「其他分组」，免得满屏都是只有一两个点的道；但至少要留一条具名的道。
      // 责任人维度：前 OWNER_TOP_LANES 名各占一道，其余合并；只多出一个人时不值得合并，直接给他一道
      let big: typeof ordered;
      let small: typeof ordered;
      if (grouped === 'owner') {
        const keepAll = ordered.length <= OWNER_TOP_LANES + 1;
        big = keepAll ? ordered : ordered.slice(0, OWNER_TOP_LANES);
        small = keepAll ? [] : ordered.slice(OWNER_TOP_LANES);
      } else {
        big = ordered.filter(([, g]) => g.list.length > SMALL_LANE_MAX);
        small = ordered.filter(([, g]) => g.list.length <= SMALL_LANE_MAX);
      }
      const mergeSmall = big.length > 0 && small.length > 0;
      for (const [key, group] of mergeSmall ? big : ordered) {
        lanes.push({ key, label: group.label, groupKind: group.kind, count: group.list.length, dots: stack(group.list) });
      }
      if (mergeSmall) {
        const rest = small.flatMap(([, g]) => g.list);
        lanes.push({
          key: `${grouped}:other`,
          label: OTHER_LANE_LABEL[grouped],
          groupKind: undefined,
          mergedFrom: small.map(([, g]) => g.label),
          count: rest.length,
          dots: stack(rest),
        });
      }
    } else {
      // 按证据在故事里的作用分层：材料 → 群讨论 → 问题（按分类细分）→ 认识 → 行动；同层里的子类型用圆点形状区分
      const groups = new Map<string, { label: string; title?: string; list: StorylineMemberItem[] }>();
      const rest: StorylineMemberItem[] = [];
      for (const m of placed) {
        const role = roleLaneOf(m);
        if (!role) {
          rest.push(m);
          continue;
        }
        const group = groups.get(role.key) ?? { label: role.label, title: role.title, list: [] };
        group.list.push(m);
        groups.set(role.key, group);
      }
      // 问题按分类细分后：点数不足 SMALL_ROLE_LANE_MIN 的细分道和未分类的问题并成「问题 · 其他」；
      // 细分道全都很小时整体并回一道「会议问题」；只有一种分类时保留它的名字
      const questionKeys = [...groups.keys()].filter((k) => k.startsWith('question:'));
      if (questionKeys.length > 1) {
        const small = questionKeys.filter(
          (k) => k === QUESTION_NONE || groups.get(k)!.list.length < SMALL_ROLE_LANE_MIN,
        );
        const allSmall = small.length === questionKeys.length;
        if (allSmall || small.length > 1 || small.includes(QUESTION_NONE)) {
          const target = allSmall ? QUESTION_ALL : QUESTION_OTHER;
          const from = small.filter((k) => k !== QUESTION_NONE).map((k) => groups.get(k)!.label);
          const merged = small.flatMap((k) => groups.get(k)!.list);
          for (const k of small) groups.delete(k);
          groups.set(target.key, {
            label: target.label,
            title: allSmall
              ? '会议问题：各分类点数都不足 3，合成一道'
              : `合并了${from.length ? `点数不足 ${SMALL_ROLE_LANE_MIN} 的分类（${from.join('、')}）` : ''}${
                  from.length && small.includes(QUESTION_NONE) ? '和' : ''
                }${small.includes(QUESTION_NONE) ? '未分类的问题' : ''}`,
            list: merged,
          });
        }
      }
      const rankOf = (key: string) => {
        const i = ROLE_ORDER.indexOf(key);
        return i < 0 ? ROLE_ORDER.length : i;
      };
      for (const [key, g] of [...groups.entries()].sort((a, b) => rankOf(a[0]) - rankOf(b[0]))) {
        lanes.push({ key, label: g.label, title: g.title, count: g.list.length, dots: stack(g.list) });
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
      const head = `${m.title ?? m.id}${m.at ? ` · ${m.at.slice(0, 10)}` : ' · 待补日期'}${m.pinned ? ' · 已置顶' : ''}${scopeHint(m)}${
        m.ownerName ? ` · ${ownerText(m)}` : ''
      }`;
      const note = mergeNote(m);
      if (!note) return [head];
      return [`${head} · ${note}`, ...(m.merged?.variants ?? []).map((v) => `· ${v}`)];
    })
    .join('\n');
}

interface Selection {
  pointKey?: string;
  heading: string;
  items: StorylineMemberItem[];
}

interface Hover {
  /** 悬停的点上的全部成员：同日叠放的点不止一个 */
  members: StorylineMemberItem[];
  x: number;
  y: number;
}

export function StorylineLineLanes({
  label,
  members,
  laneBy = 'kind',
  selectedKey,
  onSelectEvent,
  onOpenNode,
}: {
  label: string;
  members: readonly StorylineMemberItem[];
  laneBy?: LaneDimension;
  selectedKey?: string | null;
  onSelectEvent?: (key: string | null) => void;
  /** 打开成员的节点详情；不传时面板只展示不跳转 */
  onOpenNode?: (kind: string, id: string) => void;
}) {
  const layout = useMemo(() => buildLayout(label, members, laneBy), [label, members, laneBy]);
  const undatedCount = layout.undated.length;
  const ungroupedCount = layout.ungrouped.length;
  // 证据类型维度下人人都分得到道，不会出现「未标注…」
  const missingNoun = laneBy !== 'kind' ? MISSING_NOUN[laneBy] : '';
  const noteStyle = { padding: '28px 0', textAlign: 'center', fontSize: 13, color: 'var(--kb-ink-3, #6b7280)' } as const;

  const [hover, setHover] = useState<Hover | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  // 上方跨视图选中条关闭时，同步清除点选面板。整道选择仍由泳道图管理。
  useEffect(() => {
    if (selectedKey === null) setSelection(previous => previous?.pointKey ? null : previous);
  }, [selectedKey]);
  // 点人高亮：选中某个责任人后，他负责的点照常显示，其余变淡；任何维度都可用
  const [focusOwner, setFocusOwner] = useState<string | null>(null);
  const [showAllOwners, setShowAllOwners] = useState(false);
  const owners = useMemo(() => ownerCounts(members), [members]);

  // 换线 / 换维度 / 成员变了之后，旧选择不再对应图上的点
  const memberSig = members.map(memberKey).join('|');
  useEffect(() => {
    setSelection(null);
    setHover(null);
  }, [label, laneBy, memberSig]);
  useEffect(() => {
    setFocusOwner(null);
    setShowAllOwners(false);
  }, [label, memberSig]);

  const selectDot = useCallback((lane: Lane, d: MemberDot) => {
    const items = dotsNear(lane, d.x).sort(byDate);
    const days = [...new Set(items.map((m) => day(m.at)))];
    const when = days.length === 1 ? days[0] : `${days[0]} ～ ${days[days.length - 1]}`;
    onSelectEvent?.(memberKey(d.member));
    setSelection({ pointKey: memberKey(d.member), heading: `${shortLabel(lane.label, 16)} · ${when} · ${items.length} 条`, items });
  }, [onSelectEvent]);

  const selectLane = useCallback((lane: Lane) => {
    onSelectEvent?.(null);
    setSelection({
      heading: `${lane.label} · 全部 ${lane.count} 条`,
      items: lane.dots.flatMap((d) => d.members).sort(byDate),
    });
  }, [onSelectEvent]);

  const selectedKeys = useMemo(() => new Set((selection?.items ?? []).map(memberKey)), [selection]);
  const clearSelection = () => {
    setSelection(null);
    onSelectEvent?.(null);
  };
  const onKey = (run: () => void) => (e: ReactKeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      run();
    } else if (e.key === 'Escape') {
      clearSelection();
    }
  };

  if (members.length === 0) {
    return <div style={noteStyle}>本线暂无证据成员，泳道将在成员入库后生长。</div>;
  }
  if (layout.lanes.length === 0) {
    // 画不出任何一道时直接说明原因，不留一张空图
    return (
      <div style={noteStyle}>
        {ungroupedCount > 0
          ? `这条故事线有日期的 ${ungroupedCount} 份成员都没有${missingNoun}，按「${DIMENSION_LABEL[laneBy]}」分不出泳道，可以切换到「证据类型」查看。`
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
            ungroupedCount > 0 ? ` · 未标注${missingNoun} ${ungroupedCount}` : ''
          }${undatedCount > 0 ? ` · 未标注日期 ${undatedCount}` : ''} · 点击圆点或泳道名查看事件`}
        </span>
      </div>
      {owners.length > 0 ? (
        <OwnerFocusBar
          owners={owners}
          focus={focusOwner}
          showAll={showAllOwners}
          onShowAll={() => setShowAllOwners(true)}
          onFocus={(name) => setFocusOwner((cur) => (cur === name ? null : name))}
        />
      ) : null}
      <div style={{ overflowX: 'auto' }}>
        <div style={{ position: 'relative', minWidth: 620 }}>
          <svg
            viewBox={`0 0 ${WIDTH} ${layout.height}`}
            style={{ width: '100%', display: 'block' }}
            role="img"
            aria-label={`${label} 线级泳道：泳道为${
              laneBy === 'scope'
                ? '会议分组（项目 / 相关方）'
                : laneBy === 'kind'
                  ? '证据作用（材料 / 问题 / 认识 / 行动）'
                  : DIMENSION_LABEL[laneBy]
            }，点为成员按日期排布`}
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
              const laneTitle = lane.mergedFrom?.length
                ? laneBy === 'owner'
                  ? `前 ${OWNER_TOP_LANES} 名以外的 ${lane.mergedFrom.length} 位责任人：${lane.mergedFrom.join('、')}`
                  : `合并了 ${lane.mergedFrom.length} 个不超过 ${SMALL_LANE_MAX} 个点的${missingNoun}：${lane.mergedFrom.join('、')}`
                : lane.title ?? lane.label;
              return (
                <g key={lane.key}>
                  <rect x={0} y={yTop} width={WIDTH} height={LANE_HEIGHT} fill={li % 2 === 0 ? 'var(--kb-surface-2, #F7F4EC)' : 'transparent'} />
                  <line x1={LEFT} y1={cy} x2={RIGHT} y2={cy} stroke="var(--kb-line, #E4E0D5)" strokeWidth={1} />
                  <text
                    x={LEFT - 10}
                    y={cy + 4}
                    textAnchor="end"
                    fontSize={12}
                    fill="var(--kb-ink-2, #3B4046)"
                    style={{ cursor: 'pointer' }}
                    role="button"
                    tabIndex={0}
                    aria-label={`列出「${lane.label}」全部 ${lane.count} 条`}
                    data-lane={lane.key}
                    onClick={() => selectLane(lane)}
                    onKeyDown={onKey(() => selectLane(lane))}
                  >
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
                    const badgeLeft = d.x > RIGHT - 44;
                    const selected = d.members.some((m) => selectedKey === memberKey(m) || selectedKeys.has(memberKey(m)));
                    const pinned = d.members.some((m) => m.pinned);
                    const hitLabel =
                      d.members.length > 1
                        ? `${day(d.member.at)} · 叠放 ${d.members.length} 条：${d.members.map((m) => m.title ?? m.id).join('、')}`
                        : `${d.member.title ?? d.member.id} · ${day(d.member.at)}`;
                    return (
                      <g
                        key={`${lane.key}-${di}`}
                        opacity={focusOwner && !d.members.some((m) => m.ownerName === focusOwner) ? 0.15 : 1}
                        data-focus={focusOwner ? (d.members.some((m) => m.ownerName === focusOwner) ? 'on' : 'off') : undefined}
                      >
                        <DotMark
                          dot={d}
                          cy={cy}
                          outline={selected ? 'var(--kb-ink, #1F2328)' : pinned ? 'var(--kb-accent, #C25E3B)' : null}
                        />
                        {d.members.length > 1 ? (
                          <text
                            x={badgeLeft ? d.x - d.r - 3 : d.x + d.r + 3}
                            y={cy + 3.5}
                            textAnchor={badgeLeft ? 'end' : 'start'}
                            fontSize={9.5}
                            fill="var(--kb-ink-3, #8A94A0)"
                            pointerEvents="none"
                          >
                            {`×${d.members.length}`}
                          </text>
                        ) : null}
                        {/* 透明的大命中区：圆点只有 5px，手机上点不中 */}
                        <circle
                          cx={d.x}
                          cy={cy}
                          r={11}
                          fill="transparent"
                          style={{ cursor: 'pointer', outline: 'none' }}
                          role="button"
                          tabIndex={0}
                          aria-label={hitLabel}
                          aria-pressed={selected}
                          data-member={memberKey(d.member)}
                          onMouseEnter={() => setHover({ members: d.members, x: d.x, y: cy })}
                          onFocus={() => setHover({ members: d.members, x: d.x, y: cy })}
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
          </svg>
          {hover ? <HoverCard hover={hover} height={layout.height} /> : null}
        </div>
      </div>
      <LanesLegend members={members} />
      {selection ? (
        <SelectionPanel selection={selection} onClose={clearSelection} onOpenNode={onOpenNode} />
      ) : null}
    </div>
  );
}

/**
 * 一个点的图形：颜色按证据类型，形状按会议信号子类型，空心 / 实心按问题状态。
 * outline = 选中或置顶时的描边；空心点本身就用类型色描边，选中时改用选中色加粗。
 */
function DotMark({ dot, cy, outline }: { dot: MemberDot; cy: number; outline: string | null }) {
  const color = dotColor(dot.member);
  const fill = dotFillOf(dot.members);
  const shape = dotShapeOf(dot.member);
  const hollow = fill !== 'solid';
  const common = {
    fill: hollow ? 'var(--kb-surface, #fff)' : color,
    fillOpacity: hollow ? 1 : 0.85,
    stroke: outline ?? (hollow ? color : 'none'),
    strokeWidth: outline ? 2 : hollow ? 1.8 : 0,
    pointerEvents: 'none' as const,
    'data-fill': fill,
    'data-shape': shape,
  };
  const title = <title>{dotTitle(dot)}</title>;
  return (
    <>
      {fill === 'chronic' ? (
        <circle cx={dot.x} cy={cy} r={dot.r + 3} fill="none" stroke={color} strokeWidth={1} strokeDasharray="2 2" pointerEvents="none" />
      ) : null}
      {shape === 'circle' ? (
        <circle cx={dot.x} cy={cy} r={dot.r} {...common}>
          {title}
        </circle>
      ) : (
        <path d={shapePath(shape, dot.x, cy, dot.r)} {...common}>
          {title}
        </path>
      )}
    </>
  );
}

/** 图例：只列这条线上实际出现的形状和问题状态，不出现的不占位 */
function LanesLegend({ members }: { members: readonly StorylineMemberItem[] }) {
  const items: { key: string; glyph: string; text: string }[] = [];
  const signalTypes = new Set(members.filter((m) => m.kind === 'meeting_signal').map((m) => m.signalType ?? ''));
  for (const [type, shape] of Object.entries(SIGNAL_SHAPE)) {
    if (signalTypes.has(type)) items.push({ key: `s-${type}`, glyph: SHAPE_GLYPH[shape], text: sourceKindLabel('meeting_signal', type) });
  }
  const fills = new Set(members.filter((m) => m.kind === 'meeting_question').map((m) => dotFillOf([m])));
  if (fills.has('hollow')) items.push({ key: 'f-hollow', glyph: '○', text: '问题未决' });
  if (fills.has('solid')) items.push({ key: 'f-solid', glyph: '●', text: '问题已解决' });
  if (fills.has('chronic')) items.push({ key: 'f-chronic', glyph: '◎', text: '问题反复出现' });
  if (items.length === 0) return null;
  return (
    <div aria-label="图例" style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', marginTop: 6, fontSize: 11.5, color: 'var(--kb-ink-3, #6b7280)' }}>
      {items.map((i) => (
        <span key={i.key}>
          <span aria-hidden="true" style={{ marginRight: 4 }}>
            {i.glyph}
          </span>
          {i.text}
        </span>
      ))}
    </div>
  );
}

/** 类型行的附加说明：会议问题带上分类和状态 */
function memberFacet(m: StorylineMemberItem): string {
  if (m.kind !== 'meeting_question') return '';
  const parts = [
    QUESTION_CATEGORY_LABEL[m.questionCategory ?? ''],
    STATUS_LABEL[m.questionStatus ?? ''],
  ].filter(Boolean);
  return parts.length ? ` · ${parts.join(' · ')}` : '';
}

/** 责任人及其有日期的成员数，按条数降序、同数按名字；只算画得出来的（有日期）成员 */
export function ownerCounts(members: readonly StorylineMemberItem[]): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const m of members) {
    const name = m.ownerName?.trim();
    if (name && m.at) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** 点人高亮条：一排责任人名字，点一下高亮他的点、再点取消；人多时先列前几名，其余收在「更多」里 */
function OwnerFocusBar({
  owners,
  focus,
  showAll,
  onShowAll,
  onFocus,
}: {
  owners: { name: string; count: number }[];
  focus: string | null;
  showAll: boolean;
  onShowAll: () => void;
  onFocus: (name: string) => void;
}) {
  // 选中的人即使排在后面也要显示出来，免得高亮着却找不到按钮取消
  const visible = showAll
    ? owners
    : owners.filter((o, i) => i < FOCUS_CHIPS_VISIBLE || o.name === focus);
  const hidden = owners.length - visible.length;
  const chip = (active: boolean) =>
    ({
      border: `1px solid ${active ? 'var(--kb-ink, #1F2328)' : 'var(--kb-line, #E4E0D5)'}`,
      background: active ? 'var(--kb-ink, #1F2328)' : 'var(--kb-surface, #fff)',
      color: active ? 'var(--kb-surface, #fff)' : 'var(--kb-ink-2, #3B4046)',
      borderRadius: 999,
      padding: '1px 9px',
      fontSize: 11.5,
      cursor: 'pointer',
    }) as const;
  return (
    <div role="group" aria-label="按责任人高亮" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 8 }}>
      <span style={{ fontSize: 11.5, color: 'var(--kb-ink-3, #6b7280)' }}>高亮责任人</span>
      {visible.map((o) => (
        <button
          key={o.name}
          type="button"
          aria-pressed={focus === o.name}
          data-owner={o.name}
          style={chip(focus === o.name)}
          onClick={() => onFocus(o.name)}
        >
          {o.name} <span style={{ opacity: 0.6 }}>{o.count}</span>
        </button>
      ))}
      {hidden > 0 ? (
        <button type="button" style={{ ...chip(false), borderStyle: 'dashed' }} onClick={onShowAll}>
          更多 {hidden} 人
        </button>
      ) : null}
    </div>
  );
}

/** 悬停卡：即时显示（原生 title 要等一秒且手机上没有）；靠右的点卡片向左展开，最上一道的卡片放到点下方 */
function HoverCard({ hover, height }: { hover: Hover; height: number }) {
  const { members, x, y } = hover;
  const right = x > WIDTH * 0.7;
  const below = y < LANE_HEIGHT * 1.5;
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
      {members.map((m) => {
        const scope = scopeText(m);
        return (
          <div key={memberKey(m)} style={members.length > 1 ? { marginBottom: 4 } : undefined}>
            <div style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>
              {sourceKindLabel(m.kind, m.signalType)}
              {memberFacet(m)} · {day(m.at)}
              {m.pinned ? ' · 已置顶' : ''}
            </div>
            <div style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{m.title || m.id}</div>
            {mergeNote(m) ? <div style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>{mergeNote(m)}</div> : null}
            {scope ? <div style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>{scope}</div> : null}
            {m.ownerName ? <div style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>{ownerText(m)}</div> : null}
          </div>
        );
      })}
    </div>
  );
}

/** 图下的详情面板：选中的点（含同日重叠点）或整条泳道的成员，按日期排；每条可打开节点详情 */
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
              <span aria-hidden style={{ flex: '0 0 auto', width: 8, height: 8, borderRadius: 4, marginTop: 6, background: dotColor(m) }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>
                  {sourceKindLabel(m.kind, m.signalType)}
                  {memberFacet(m)} · {day(m.at)}
                  {m.pinned ? ' · 已置顶' : ''}
                  {scope ? ` · ${scope}` : ''}
                  {m.ownerName ? ` · ${ownerText(m)}` : ''}
                </div>
                <div style={{ fontSize: 13, lineHeight: 1.5, color: 'var(--kb-ink, #1F2328)', overflowWrap: 'anywhere' }}>{m.title || m.id}</div>
                {mergeNote(m) ? <div style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>{mergeNote(m)}</div> : null}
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
  return (
    <select aria-label="泳道维度" value={value} onChange={e => onChange(e.target.value as LaneDimension)}>
      {(['kind', 'scope', 'owner'] as const).map(key => (
        <option key={key} value={key}>{DIMENSION_LABEL[key]}</option>
      ))}
    </select>
  );
}
