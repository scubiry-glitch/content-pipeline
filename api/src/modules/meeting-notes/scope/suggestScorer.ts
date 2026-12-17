// ADR-006 阶段 2b：给会议猜「项目 / 相关方」分组（纯函数，不碰数据库）。
// 三个信号各自按最大值归一后相加：
//   S1 mention   分组名或别名在标题、正文中出现（标题命中额外 +5）
//   S2 people    本场参会人参加过的其他会议，挂在哪些分组（按对方会议人数摊薄）
//   S3 storyline 本场问题所在故事线上，其他已归类会议的分组分布
// 只建议、不绑定（§7.3）。S2、S3 都不使用本场自己的绑定，所以对已绑定会议回放即是留一法评估。

export type SuggestKind = 'project' | 'client';
export type Signal = 'mention' | 'people' | 'storyline';

export interface ScopeCandidate {
  id: string;
  kind: SuggestKind;
  name: string;
  /** 名称 + 可用别名（调用方负责去掉过短或 slug 形式的别名） */
  names: string[];
}

export interface SuggestInputs {
  scopes: ScopeCandidate[];
  bindings: { meetingId: string; scopeId: string }[];
  participants: { meetingId: string; personId: string }[];
  personNames: Record<string, string>;
  /** 每条故事线上，每个会议问题成员对应的会议（同一会议多个问题会重复出现） */
  lines: { label: string; meetingIds: string[] }[];
}

export interface MeetingText {
  id: string;
  title: string;
  body: string;
}

export interface Reason {
  signal: Signal;
  sources?: string[];
  text: string;
  /** 该信号归一后的贡献（0–1） */
  weight: number;
}

export interface ScopeScore {
  scopeId: string;
  kind: SuggestKind;
  score: number;
  reasons: Reason[];
}

export interface Suggestion extends ScopeScore {
  rank: number;
  /** 仅第一名：第一名分数 / 第二名分数；没有第二名时为 null */
  lead: number | null;
}

export interface SuggestContext {
  scopes: ScopeCandidate[];
  scopeById: Map<string, ScopeCandidate>;
  bindings: Map<string, Set<string>>;
  people: Map<string, Set<string>>;
  personMeetings: Map<string, Set<string>>;
  personNames: Record<string, string>;
  lines: { label: string; meetingIds: string[] }[];
  linesByMeeting: Map<string, number[]>;
}

const push = <K, V>(m: Map<K, Set<V>>, k: K, v: V) => (m.get(k) ?? m.set(k, new Set()).get(k)!).add(v);
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const ASCII_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._&-]*$/;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 中文名按子串计数；纯英文 / 数字名按整词、不分大小写（避免「ai」命中 email、said） */
function occurrences(text: string, needle: string) {
  if (!needle) return 0;
  if (!ASCII_NAME.test(needle)) return text.split(needle).length - 1;
  return text.match(new RegExp(`(?<![A-Za-z0-9])${escapeRe(needle)}(?![A-Za-z0-9])`, 'gi'))?.length ?? 0;
}

export function buildSuggestContext(inputs: SuggestInputs): SuggestContext {
  const scopeById = new Map(inputs.scopes.map((s) => [s.id, s]));
  const bindings = new Map<string, Set<string>>();
  for (const b of inputs.bindings) if (scopeById.has(b.scopeId)) push(bindings, b.meetingId, b.scopeId);
  const people = new Map<string, Set<string>>();
  const personMeetings = new Map<string, Set<string>>();
  for (const p of inputs.participants) {
    push(people, p.meetingId, p.personId);
    push(personMeetings, p.personId, p.meetingId);
  }
  const linesByMeeting = new Map<string, number[]>();
  inputs.lines.forEach((l, i) => {
    for (const mid of new Set(l.meetingIds)) (linesByMeeting.get(mid) ?? linesByMeeting.set(mid, []).get(mid)!).push(i);
  });
  return {
    scopes: inputs.scopes, scopeById, bindings, people, personMeetings,
    personNames: inputs.personNames, lines: inputs.lines, linesByMeeting,
  };
}

type Raw = Map<string, { value: number; text: string; sources?: string[] }>;

function mentionSignal(ctx: SuggestContext, m: MeetingText): Raw {
  const out: Raw = new Map();
  const title = m.title ?? '';
  const body = m.body ?? '';
  for (const s of ctx.scopes) {
    let titleHits = 0;
    let bodyHits = 0;
    let best = { name: '', title: 0, body: 0 };
    for (const name of s.names) {
      const t = occurrences(title, name);
      const b = occurrences(body, name);
      titleHits += t;
      bodyHits += b;
      if (t > best.title || (t === best.title && b > best.body)) best = { name, title: t, body: b };
    }
    if (!titleHits && !bodyHits) continue;
    const text = titleHits
      ? `标题提到「${best.name}」${bodyHits ? `，正文 ${bodyHits} 次` : ''}`
      : `正文提到「${best.name}」${bodyHits} 次`;
    out.set(s.id, { value: titleHits + bodyHits + (titleHits ? 5 : 0), text });
  }
  return out;
}

function peopleSignal(ctx: SuggestContext, m: MeetingText): Raw {
  const out: Raw = new Map();
  const mine = ctx.people.get(m.id);
  if (!mine) return out;
  const shared = new Map<string, string[]>();
  for (const p of [...mine].sort(byText))
    for (const other of ctx.personMeetings.get(p) ?? [])
      if (other !== m.id) (shared.get(other) ?? shared.set(other, []).get(other)!).push(p);
  const detail = new Map<string, { value: number; persons: Set<string>; meetings: Set<string> }>();
  for (const [other, persons] of shared) {
    const scopes = ctx.bindings.get(other);
    if (!scopes) continue;
    const w = persons.length / Math.max(1, ctx.people.get(other)?.size ?? 1);
    for (const sid of scopes) {
      const d = detail.get(sid) ?? detail.set(sid, { value: 0, persons: new Set(), meetings: new Set() }).get(sid)!;
      d.value += w;
      persons.forEach((p) => d.persons.add(p));
      d.meetings.add(other);
    }
  }
  for (const [sid, d] of detail) {
    const names = [...d.persons].sort(byText).map((p) => ctx.personNames[p] ?? '未命名');
    const who = names.length > 3 ? `${names.slice(0, 3).join('、')} 等 ${names.length} 人` : names.join('、');
    out.set(sid, { value: d.value, sources:[...d.meetings].sort(), text: `参会人 ${who} 参加过该分组的 ${d.meetings.size} 场会议` });
  }
  return out;
}

function storylineSignal(ctx: SuggestContext, m: MeetingText): Raw {
  const out: Raw = new Map();
  const parts = new Map<string, { value: number; best: { value: number; text: string }; lines: number; sources:Set<string> }>();
  for (const i of ctx.linesByMeeting.get(m.id) ?? []) {
    const line = ctx.lines[i];
    const mine = line.meetingIds.filter((x) => x === m.id).length;
    const dist = new Map<string, number>();
    const distinct = new Map<string, Set<string>>();
    const boundOthers = new Set<string>();
    let total = 0;
    for (const other of line.meetingIds) {
      if (other === m.id) continue;
      const scopes = ctx.bindings.get(other);
      if (!scopes) continue;
      total += 1;
      boundOthers.add(other);
      for (const sid of scopes) {
        dist.set(sid, (dist.get(sid) ?? 0) + 1);
        push(distinct, sid, other);
      }
    }
    for (const [sid, n] of dist) {
      const value = (mine * n) / Math.max(1, total);
      const text = `问题所在故事线「${line.label}」里 ${distinct.get(sid)!.size}/${boundOthers.size} 场已归类会议属于该分组`;
      const p = parts.get(sid) ?? parts.set(sid, { value: 0, best: { value: -1, text }, lines: 0, sources:new Set<string>() }).get(sid)!;
      p.value += value;
      p.lines += 1;
      distinct.get(sid)?.forEach(id=>p.sources.add(id));
      if (value > p.best.value) p.best = { value, text };
    }
  }
  for (const [sid, p] of parts)
    out.set(sid, { value: p.value, sources:[...p.sources].sort(), text: p.lines > 1 ? `${p.best.text}（另有 ${p.lines - 1} 条线）` : p.best.text });
  return out;
}

const SIGNALS: [Signal, (ctx: SuggestContext, m: MeetingText) => Raw][] = [
  ['mention', mentionSignal],
  ['people', peopleSignal],
  ['storyline', storylineSignal],
];

/** 所有候选分组（两种类型）的得分，高分在前 */
export function scoreMeeting(ctx: SuggestContext, m: MeetingText): ScopeScore[] {
  const scores = new Map<string, ScopeScore>();
  for (const [signal, fn] of SIGNALS) {
    const raw = fn(ctx, m);
    const max = Math.max(0, ...[...raw.values()].map((r) => r.value));
    if (!max) continue;
    for (const [sid, r] of raw) {
      const scope = ctx.scopeById.get(sid);
      if (!scope) continue;
      const weight = r.value / max;
      const s = scores.get(sid) ?? scores.set(sid, { scopeId: sid, kind: scope.kind, score: 0, reasons: [] }).get(sid)!;
      s.score += weight;
      s.reasons.push({ signal, text: r.text, ...(r.sources?{sources:r.sources}:{}), weight });
    }
  }
  for (const s of scores.values()) s.reasons.sort((a, b) => b.weight - a.weight);
  const name = (id: string) => ctx.scopeById.get(id)?.name ?? id;
  return [...scores.values()].sort((a, b) => b.score - a.score || byText(name(a.scopeId), name(b.scopeId)));
}

export function pickSuggestions(
  scores: ScopeScore[],
  kind: SuggestKind,
  opts: { limit?: number; exclude?: Set<string>; minScore?: number } = {},
): Suggestion[] {
  const ranked = scores.filter((s) => s.kind === kind && !opts.exclude?.has(s.scopeId));
  const shown = ranked.slice(0, opts.limit ?? 3).filter((s) => s.score >= (opts.minScore ?? 0));
  return shown.map((s, i) => ({
    ...s,
    rank: i + 1,
    lead: i === 0 && ranked.length > 1 ? s.score / Math.max(1e-9, ranked[1].score) : null,
  }));
}

export interface KindEvaluation {
  samples: number;
  covered: number;
  top1: number;
  top3: number;
  /** 按第一名领先倍数分档的首选命中：≥2 倍 / 1.4–2 倍 / <1.4 倍（只有一个候选时记入 ≥2 倍） */
  leadBuckets: { label: string; count: number; hits: number }[];
}

/** 对已绑定的会议回放：建议的第一名 / 前三名是否命中现有绑定 */
export function evaluateSuggestions(
  ctx: SuggestContext,
  meetings: MeetingText[],
  opts: { minScore?: number } = {},
): Record<SuggestKind, KindEvaluation> {
  const result = {} as Record<SuggestKind, KindEvaluation>;
  for (const kind of ['project', 'client'] as const) {
    const buckets = [
      { label: '≥2 倍', lo: 2, count: 0, hits: 0 },
      { label: '1.4–2 倍', lo: 1.4, count: 0, hits: 0 },
      { label: '<1.4 倍', lo: 0, count: 0, hits: 0 },
    ];
    const r: KindEvaluation = { samples: 0, covered: 0, top1: 0, top3: 0, leadBuckets: [] };
    for (const m of meetings) {
      const truth = [...(ctx.bindings.get(m.id) ?? [])].filter((sid) => ctx.scopeById.get(sid)?.kind === kind);
      if (!truth.length) continue;
      r.samples += 1;
      const picks = pickSuggestions(scoreMeeting(ctx, m), kind, { minScore: opts.minScore });
      if (!picks.length) continue;
      r.covered += 1;
      const hit = truth.includes(picks[0].scopeId);
      if (hit) r.top1 += 1;
      if (picks.some((p) => truth.includes(p.scopeId))) r.top3 += 1;
      const lead = picks[0].lead ?? Infinity;
      const b = buckets.find((x) => lead >= x.lo)!;
      b.count += 1;
      if (hit) b.hits += 1;
    }
    r.leadBuckets = buckets.map(({ label, count, hits }) => ({ label, count, hits }));
    result[kind] = r;
  }
  return result;
}
