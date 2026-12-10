// webapp/src/apps/knowledge/storylineMembers.ts
// 故事线工作区 · 成员的显示层整理：去标题杂质、处理未来日期、折叠重复与相似问法、折叠同一天的相似会议信号
// （同一场会导入了纪要 + 逐字稿等多份文件时，每份各抽一遍决议 / 承诺，字面略有出入）
// 只决定「怎么显示」，不改任何数据：被折叠的成员挂在代表成员的 merged 字段下，随时可以还原
import type { MemberMergeInfo, StorylineMemberItem } from './storylinesModel';
import { sourceKindLabel } from './sourceKinds';

/** 标题结尾的文件名编号：连字符连起来的一串 UUID，以及它前面的分隔符 */
const FILE_ID_TAIL = /[\s\-—–_~.]*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 比较问法时去掉的虚词：它们换个位置不影响意思 */
const FUNCTION_WORDS = /如何|怎么|怎样|是否|能否|可以|应该|应当|进行|什么|哪些|哪个|哪里|为什么|为何|多少|的话/g;
const FUNCTION_CHARS = /[的了将把被给与和及或在中对为是有会要就都也还又再这那其之等各]/g;
/** 去掉虚词后至少要有这么多字，字面比较才可靠 */
const MIN_CONTENT_LENGTH = 10;
/** 去掉虚词后两边用字的重合度门槛：只合并改写幅度小的问法，宁可漏合不可错合 */
const SIMILAR_CONTAINMENT = 0.92;
/**
 * 会议信号相似度门槛：两句去标点后的二字组，较短一句有这么大比例出现在另一句里。
 * 用真实数据校过：≥0.5 的同日配对都是同一件事的两种记法；0.46 起开始出现意思不同的句子。
 */
const SIGNAL_SIMILARITY = 0.5;
/** 二字组太少（短句）时字面比较不可靠，不折叠 */
const MIN_SIGNAL_BIGRAMS = 6;
/** 决议与承诺常是同一句话的两种抽法，可以互相折叠；其他子类型只和同类折叠 */
const signalFamily = (t?: string | null) => (t === 'decision' || t === 'commitment' ? 'action' : t ?? '');

/** 去掉标题结尾的文件名编号（如「…廖俊平---75c3bc77-…」），其余原样保留。 */
export function cleanMemberTitle(title: string): string {
  return title.replace(FILE_ID_TAIL, '').replace(/[\s\-—–_~.]+$/, '').trim();
}

function localToday(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 日期是否晚于今天（只比较到日）。 */
export function isFutureDate(at: string | null | undefined, today = localToday()): boolean {
  return typeof at === 'string' && at.length >= 10 && at.slice(0, 10) > today;
}

const normalize = (s: string) => s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

/** 去掉虚词后剩下的「实词字」，用来比较两个问法说的是不是同一件事。 */
const contentOf = (s: string) => normalize(s).replace(FUNCTION_WORDS, '').replace(FUNCTION_CHARS, '');

/** 同一天的两个问题是否是同一个问题的不同问法。 */
export function isSimilarQuestion(a: string, b: string): boolean {
  const x = normalize(a);
  const y = normalize(b);
  if (x === y) return true;
  const cx = contentOf(a);
  const cy = contentOf(b);
  if (Math.min(cx.length, cy.length) < MIN_CONTENT_LENGTH) return false;
  const small = new Set(cx.length <= cy.length ? cx : cy);
  const large = new Set(cx.length <= cy.length ? cy : cx);
  let shared = 0;
  for (const ch of small) if (large.has(ch)) shared++;
  return shared / small.size >= SIMILAR_CONTAINMENT;
}

function bigrams(s: string): Set<string> {
  const t = normalize(s);
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

/** 同一天的两条会议信号是否是同一件事的两种记法。 */
export function isSimilarSignal(a: string, b: string): boolean {
  if (normalize(a) === normalize(b)) return true;
  const x = bigrams(a);
  const y = bigrams(b);
  const [small, large] = x.size <= y.size ? [x, y] : [y, x];
  if (small.size < MIN_SIGNAL_BIGRAMS) return false;
  let shared = 0;
  for (const g of small) if (large.has(g)) shared++;
  return shared / small.size >= SIGNAL_SIMILARITY;
}

/** 代表成员的优先级：置顶优先；会议信号里决议优先于承诺（决议说「定了什么」，承诺是它的执行） */
function outranks(m: StorylineMemberItem, keep: StorylineMemberItem): boolean {
  if (m.pinned !== keep.pinned) return Boolean(m.pinned);
  return m.kind === 'meeting_signal' && m.signalType === 'decision' && keep.signalType === 'commitment';
}

interface Cluster {
  /** 保留下来显示的成员 */
  keep: StorylineMemberItem;
  /** 被折叠的成员 */
  folded: StorylineMemberItem[];
  similar: boolean;
  /** 这组成员里第一条在输入里的位置，决定输出顺序 */
  at: number;
}

/** 会议信号带上子类型族：同一句话被抽成假设和承诺时是两件事，不算重复；决议与承诺算一族 */
const exactKey = (m: StorylineMemberItem) =>
  `${m.kind}${m.kind === 'meeting_signal' ? `:${signalFamily(m.signalType)}` : ''}|${m.title ? normalize(m.title) : `#${m.id}`}|${m.at ? m.at.slice(0, 10) : ''}`;

/** 把一条成员折叠进某一组；如果它比组里保留的那条更该显示（置顶、决议优先于承诺），改由它来显示，原来看的那条转为被折叠 */
function fold(cluster: Cluster, m: StorylineMemberItem): void {
  if (outranks(m, cluster.keep)) {
    cluster.folded.push(cluster.keep);
    cluster.keep = m;
    return;
  }
  cluster.folded.push(m);
}

/**
 * 整理一条故事线的成员，供页面显示：
 * - 标题去掉结尾的文件名编号；
 * - 晚于今天的日期按待补日期处理；
 * - 类型、标题、日期完全相同的只显示第一条；
 * - 同一天、意思相同的其他问法折叠到第一条下面；
 * - 同一天、同类（决议与承诺算一类）、表述相近的会议信号折叠到一条下面，决议优先作代表。
 * 返回新对象，不修改输入；输出顺序与输入一致（被折叠成员占它所属那组第一条的位置）。
 */
export function tidyStorylineMembers(
  members: readonly StorylineMemberItem[],
  options: { today?: string } = {},
): StorylineMemberItem[] {
  const today = options.today ?? localToday();
  const prepared = members.map((m) => {
    const title = m.title ? cleanMemberTitle(m.title) : m.title;
    const future = isFutureDate(m.at, today);
    if (title === m.title && !future) return m;
    return { ...m, title, at: future ? null : m.at, ...(future ? { dateFlag: 'future' as const } : {}) };
  });

  const clusters: Cluster[] = [];
  const exact = new Map<string, Cluster>();
  // 同一天的会议问题放在一起，便于比较问法；键里带日期，不同天的记录不互相比较
  const byDay = new Map<string, Cluster[]>();

  prepared.forEach((m, index) => {
    const key = exactKey(m);
    const same = exact.get(key);
    if (same) {
      fold(same, m);
      return;
    }
    const cluster: Cluster = { keep: m, folded: [], similar: false, at: index };
    exact.set(key, cluster);

    const similarKind = m.kind === 'meeting_question' || m.kind === 'meeting_signal';
    if (similarKind && m.at && m.title) {
      const group = m.kind === 'meeting_signal' ? `signal:${signalFamily(m.signalType)}` : m.kind;
      const day = `${group}|${m.at.slice(0, 10)}`;
      const list = byDay.get(day) ?? [];
      const same = m.kind === 'meeting_signal' ? isSimilarSignal : isSimilarQuestion;
      const twin = list.find((c) => same(c.keep.title as string, m.title as string) || c.folded.some((f) => same(f.title ?? '', m.title as string)));
      if (twin) {
        twin.similar = true;
        fold(twin, m);
        // 这条的完全重复项以后也归到同一组，否则会无处可去
        exact.set(key, twin);
        return;
      }
      byDay.set(day, [...list, cluster]);
    }
    clusters.push(cluster);
  });

  return clusters
    .sort((a, b) => a.at - b.at)
    .map((cluster): StorylineMemberItem => {
      if (cluster.folded.length === 0) return cluster.keep;
      const similar = cluster.similar ? cluster.folded : [];
      const duplicates = cluster.folded.length - similar.length;
      const keep = cluster.keep;
      const alsoTypes =
        keep.kind === 'meeting_signal'
          ? [...new Set(cluster.folded.map((m) => m.signalType ?? '').filter((t) => t && t !== keep.signalType))]
          : [];
      const merged: MemberMergeInfo = {
        duplicates,
        similar: similar.length,
        variants: similar.map((m) => m.title ?? m.id).slice(0, 8),
        foldedKeys: cluster.folded.map((m) => `${m.kind}:${m.id}`),
        ...(alsoTypes.length ? { alsoTypes } : {}),
      };
      return { ...cluster.keep, merged };
    });
}

/**
 * 折叠说明，如「已折叠 2 条重复、另有 1 条相似记录（含承诺）」；没有折叠时返回空串。
 * 会议问题叫「相似问法」，会议信号叫「相似记录」（多来自同一场会的纪要 + 逐字稿各抽一遍）。
 */
export function mergeNote(m: Pick<StorylineMemberItem, 'kind' | 'merged'>): string {
  const merged = m.merged;
  if (!merged || (merged.duplicates === 0 && merged.similar === 0)) return '';
  const unit = m.kind === 'meeting_signal' ? '条相似记录' : '种相似问法';
  const also = merged.alsoTypes?.length
    ? `（含${merged.alsoTypes.map((t) => sourceKindLabel('meeting_signal', t)).join('、')}）`
    : '';
  return [merged.duplicates > 0 ? `已折叠 ${merged.duplicates} 条重复` : '', merged.similar > 0 ? `另有 ${merged.similar} ${unit}` : '']
    .filter(Boolean)
    .join('、') + also;
}
