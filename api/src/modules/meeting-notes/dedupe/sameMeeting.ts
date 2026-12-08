// dedupe/sameMeeting.ts — 识别“其实是同一场会议”的多份文档（确定性规则，无 LLM）
//
// 实测库里同一场会议常有多份：重复导入（日期还可能错）、上 / 下分段、转写版与非转写版、逐字稿 + 会议纪要。
// 这些文档各自被当成一场会议，会让故事线虚报“跨 N 场会议”、因果分析把同一场会议当成前后两步。
//
// 规则（按理由优先级）：
//   duplicate            内容几乎相同（5 字片段 Jaccard ≥ 0.9），不限日期——重复导入常带错日期
//   contained            短文档几乎完全包含在长文档里（包含度 ≥ 0.95），不限日期——分段 / 截取
//   similar_same_day     包含度 ≥ 0.8 且日期相差 ≤ 1 天——同一录音的不同转写版本
//   same_recording       标题带相同的 14 位录音时间戳（精确到秒）且包含度 ≥ 0.5——同一录音转写两次，转写文字差异大
//   same_title_same_day  同一天、去掉日期 / 尾巴后标题相同且不是通用会议名——逐字稿 + 纪要（纪要是改写，内容比对抓不到）
// 内容比对只看去掉空白 / 英文数字 / 标点后 ≥ 1000 字的文档。
// 同一组里内容最长的是“规范会议”（并列取日期最早、再按 id），其余映射到它。

export interface MeetingDoc {
  id: string;
  title: string;
  content: string;
  meetingDate: string | Date | null;
}

export type SameMeetingReason = 'duplicate' | 'contained' | 'similar_same_day' | 'same_recording' | 'same_title_same_day';

export interface SameMeetingResult {
  meetingId: string;
  canonicalMeetingId: string;
  reason: SameMeetingReason;
  containment: number | null;
  jaccard: number | null;
}

export const MIN_COMPARE_CHARS = 1000;
const MAX_CHARS = 60000;
const REASON_RANK: Record<SameMeetingReason, number> = { duplicate: 0, contained: 1, similar_same_day: 2, same_recording: 3, same_title_same_day: 4 };

function recordingStamp(title: string): string | null {
  const m = String(title ?? '').match(/(?:^|[^\d])(20\d{12})(?!\d)/);
  return m ? m[1] : null;
}
const GENERIC_TITLE = /(快速会议|预定的会议|个人会议室|洽谈室|录音|语音通话|meeting|test|^会议$|^会议纪要$)/i;

function normalize(s: string): string {
  return String(s ?? '').replace(/[\sA-Za-z0-9:：,，。.、;；!！?？()（）[\]【】"“”'‘’\-_#*>|/~·…—《》<>=+@%&$^`{}\\]+/g, '');
}

const SHINGLE = 5;
const SAMPLE_MOD = 4;

/** 5 字片段的 32 位哈希，按哈希取 1/4 样本（内容相同 → 样本相同；随机撞片段的概率可忽略） */
function shingles(s: string): Set<number> {
  const t = normalize(s).slice(0, MAX_CHARS);
  const set = new Set<number>();
  for (let i = 0; i + SHINGLE <= t.length; i++) {
    let h = 2166136261;
    for (let k = 0; k < SHINGLE; k++) { h ^= t.charCodeAt(i + k); h = Math.imul(h, 16777619); }
    h >>>= 0;
    if (h % SAMPLE_MOD === 0) set.add(h);
  }
  return set;
}

function compareSets(a: Set<number>, b: Set<number>) {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let inter = 0;
  for (const x of small) if (large.has(x)) inter++;
  const union = a.size + b.size - inter;
  return {
    containment: small.size ? inter / small.size : 0,
    jaccard: union ? inter / union : 0,
  };
}

export function compareContent(a: string, b: string): { containment: number; jaccard: number } {
  const r = compareSets(shingles(a), shingles(b));
  return { containment: Math.round(r.containment * 1000) / 1000, jaccard: Math.round(r.jaccard * 1000) / 1000 };
}

/** 标题核心：去日期 / 时间戳前缀、转写 / 逐字稿 / 纪要 / 分段等尾巴 */
export function titleCore(title: string): string {
  let t = String(title ?? '').normalize('NFKC').trim();
  t = t.replace(/\.(md|txt|docx?|pdf)$/i, '');
  for (let i = 0; i < 3; i++) {
    t = t
      .replace(/^\d{4}-\d{2}-\d{2}(\s+\d{1,2}:\d{2})?[\s_-]*/, '')
      .replace(/^\d{8,14}[\s_-]*/, '')
      .replace(/^\d{4,6}[\s_-]+/, '')
      .replace(/^(转写|文字记录|会议记录|录音)[_:：\s-]*/, '');
  }
  for (let i = 0; i < 4; i++) {
    t = t
      .replace(/\s*\(\d+\)\s*$/, '')
      .replace(/[\s_-]*(逐字稿文本|逐字稿|转写原文版|转写|文字稿|会议文字记录|文字记录|会议纪要|智能纪要|纪要|总结|整理版|完整版|录音文本|音频)[\s_-]*\d*$/, '')
      .replace(/[\s_-]*[上下一二三四五六]$/, '')
      .replace(/[\s_-]+\d{1,2}$/, '');
  }
  return t.replace(/[\s_-]+/g, ' ').trim();
}

function dayKey(d: string | Date | null): string | null {
  if (!d) return null;
  const t = new Date(d as any);
  if (Number.isNaN(t.getTime())) return null;
  // 按悉尼日期判断“同一天”（服务器与会议日期均为悉尼时区）
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
}

function daysApart(a: string | Date | null, b: string | Date | null): number {
  if (!a || !b) return Number.POSITIVE_INFINITY;
  return Math.abs(new Date(a as any).getTime() - new Date(b as any).getTime()) / 86_400_000;
}

export function detectSameMeetings(docs: MeetingDoc[]): SameMeetingResult[] {
  const items = docs.map((d) => ({
    ...d,
    len: normalize(d.content).length,
    rawLen: String(d.content ?? '').length,
    sets: null as Set<number> | null,
    core: titleCore(d.title),
    stamp: recordingStamp(d.title),
    day: dayKey(d.meetingDate),
  }));
  for (const it of items) if (it.len >= MIN_COMPARE_CHARS) it.sets = shingles(it.content);

  // 通用会议名（快速会议 / 预定的会议 / 录音 …）不按标题归并：同一天常有多场不同的会议同名
  const isGeneric = (core: string) => !core || core.length < 4 || GENERIC_TITLE.test(core);

  type Edge = { a: number; b: number; reason: SameMeetingReason; containment: number | null; jaccard: number | null };
  const edges: Edge[] = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const A = items[i];
      const B = items[j];
      let edge: Edge | null = null;
      if (A.sets && B.sets) {
        const { containment, jaccard } = compareSets(A.sets, B.sets);
        if (jaccard >= 0.9) edge = { a: i, b: j, reason: 'duplicate', containment, jaccard };
        else if (containment >= 0.95) edge = { a: i, b: j, reason: 'contained', containment, jaccard };
        else if (containment >= 0.8 && daysApart(A.meetingDate, B.meetingDate) <= 1) edge = { a: i, b: j, reason: 'similar_same_day', containment, jaccard };
        else if (containment >= 0.5 && A.stamp && A.stamp === B.stamp) edge = { a: i, b: j, reason: 'same_recording', containment, jaccard };
      }
      if (!edge && A.day && A.day === B.day && A.core && A.core === B.core && !isGeneric(A.core)) {
        edge = { a: i, b: j, reason: 'same_title_same_day', containment: null, jaccard: null };
      }
      if (edge) edges.push(edge);
    }
  }
  if (edges.length === 0) return [];

  // 并查集分组
  const parent = items.map((_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  for (const e of edges) parent[find(e.a)] = find(e.b);
  const groups = new Map<number, number[]>();
  items.forEach((_, i) => {
    const r = find(i);
    groups.set(r, [...(groups.get(r) ?? []), i]);
  });

  const out: SameMeetingResult[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const sorted = [...members].sort((x, y) => {
      const X = items[x];
      const Y = items[y];
      if (X.rawLen !== Y.rawLen) return Y.rawLen - X.rawLen;
      const dx = X.meetingDate ? new Date(X.meetingDate as any).getTime() : Number.POSITIVE_INFINITY;
      const dy = Y.meetingDate ? new Date(Y.meetingDate as any).getTime() : Number.POSITIVE_INFINITY;
      return dx - dy || X.id.localeCompare(Y.id);
    });
    const canonical = items[sorted[0]].id;
    const inGroup = new Set(members);
    for (const m of sorted.slice(1)) {
      // 取这个成员在组内最强的一条边作为理由
      const best = edges
        .filter((e) => (e.a === m || e.b === m) && inGroup.has(e.a) && inGroup.has(e.b))
        .sort((x, y) => REASON_RANK[x.reason] - REASON_RANK[y.reason] || (y.containment ?? 0) - (x.containment ?? 0))[0];
      out.push({
        meetingId: items[m].id,
        canonicalMeetingId: canonical,
        reason: best.reason,
        containment: best.containment === null ? null : Math.round(best.containment * 1000) / 1000,
        jaccard: best.jaccard === null ? null : Math.round(best.jaccard * 1000) / 1000,
      });
    }
  }
  return out.sort((a, b) => a.meetingId.localeCompare(b.meetingId));
}
