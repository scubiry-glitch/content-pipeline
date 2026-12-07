// titles/summaryTitle.ts — 用会议分析摘要给“通用会议名”起主题标题
//
// 背景：飞书快速会议导出的文件名都是“赵一濛(千丈松)的快速会议”，清洗文件名也区分不了；
// staged 分析已经产出摘要（summary.decision = 本场核心结论），用它提炼 6–24 字的主题即可。
// 只处理通用会议名；具体标题不动。原标题备份到 metadata.originalTitle（与 rename-meeting-titles.ts 同一字段，可回滚）。

import { titleCore } from '../dedupe/sameMeeting.js';

const GENERIC = /(快速会议|预定的会议|个人会议室|洽谈室|录音|语音通话|^meeting|test|^会议$|^会议纪要$|^文件$)/i;
const MIN_LEN = 6;
const MAX_LEN = 24;

export function needsTopicTitle(title: string): boolean {
  const core = titleCore(title);
  return !core || GENERIC.test(core);
}

/** 摘要要点：结论 + 前 3 条行动项，最多 400 字 */
export function summaryDigest(summary: any): string {
  if (!summary || typeof summary !== 'object') return '';
  const decision = String(summary.decision ?? '').trim();
  if (!decision || /未(抽取|提取|形成)出?.{0,4}(明确)?(决议|结论)/.test(decision)) return '';
  const actions = (Array.isArray(summary.actionItems) ? summary.actionItems : [])
    .slice(0, 3)
    .map((a: any) => String(a?.what ?? '').trim())
    .filter(Boolean);
  return [decision, ...actions.map((a: string) => `· ${a}`)].join('\n').slice(0, 400);
}

export const TITLE_SYSTEM_PROMPT = `你是会议整理助手。根据每场会议的结论摘要，给会议起一个主题标题。
要求：
- 6–20 个汉字左右，说清这场会议在谈什么（可用“主题：要点”的形式，如“旅居定位：只做15天以上中长期”）；
- 不要日期、不要人名、不要“会议”“讨论”这类空词结尾；
- 只输出 JSON：{"titles":[{"id":"...","title":"..."}]}`;

export function buildTitlePrompt(items: Array<{ id: string; digest: string }>): string {
  return items.map((x) => `id=${x.id}\n${x.digest}`).join('\n\n---\n\n');
}

function extractJson(raw: string): any {
  const text = String(raw ?? '');
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const s = body.indexOf('{');
  const e = body.lastIndexOf('}');
  if (s < 0 || e <= s) return null;
  try { return JSON.parse(body.slice(s, e + 1)); } catch { return null; }
}

function cleanTopic(t: string): string {
  return String(t ?? '')
    .replace(/^\s*\d{4}[-./年]\d{1,2}[-./月]\d{1,2}日?\s*/, '')
    .replace(/^[「『“"'《\s]+|[」』”"'》\s。.!！]+$/g, '')
    .trim();
}

/** 校验 LLM 输出：只收给定 id、清洗后 6–24 字 */
export function parseTopicTitles(raw: string, ids: string[]): Record<string, string> {
  const parsed = extractJson(raw);
  const list = Array.isArray(parsed?.titles) ? parsed.titles : [];
  const allowed = new Set(ids);
  const out: Record<string, string> = {};
  for (const x of list) {
    const id = String(x?.id ?? '');
    if (!allowed.has(id) || out[id]) continue;
    let t = cleanTopic(x?.title);
    if ([...t].length > MAX_LEN) {
      // 过长：在 24 字内最后一个逗号 / 顿号 / 分号处截断（“主题：要点，补充” → “主题：要点”）
      const head = [...t].slice(0, MAX_LEN + 1).join('');
      const cut = Math.max(head.lastIndexOf('，'), head.lastIndexOf('、'), head.lastIndexOf('；'), head.lastIndexOf(','));
      t = cut > 0 ? cleanTopic(head.slice(0, cut)) : t;
    }
    if ([...t].length < MIN_LEN || [...t].length > MAX_LEN) continue;
    out[id] = t;
  }
  return out;
}

/** 从文字里取会议日期：YYYY-MM-DD / YYYY年M月D日 / 14 位录音时间戳 / 8 位日期 */
export function dateInText(text: string | null | undefined): string | null {
  const s = String(text ?? '');
  const pad = (n: string) => n.padStart(2, '0');
  const valid = (y: string, m: string, d: string) => {
    const mm = Number(m); const dd = Number(d);
    return Number(y) >= 2020 && Number(y) <= 2099 && mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31 ? `${y}-${pad(m)}-${pad(d)}` : null;
  };
  let m = s.match(/(20\d{2})[-./](\d{1,2})[-./](\d{1,2})/);
  if (m) return valid(m[1], m[2], m[3]);
  m = s.match(/(20\d{2})年(\d{1,2})月(\d{1,2})日/);
  if (m) return valid(m[1], m[2], m[3]);
  m = s.match(/(?:^|[^\d])(20\d{2})(\d{2})(\d{2})(?:\d{6})?(?!\d)/);
  if (m) return valid(m[1], m[2], m[3]);
  return null;
}

/** 标题日期：原标题里的日期 > 文件名里的日期 > occurred_at > 会议视图日期（悉尼） */
export function pickTitleDate(args: { title?: string | null; filename?: string | null; occurredAt?: string | null; meetingDate?: string | Date | null }): string | null {
  return dateInText(args.title) ?? dateInText(args.filename) ?? dateInText(args.occurredAt) ?? sydneyDay(args.meetingDate ?? null);
}

function sydneyDay(meetingDate: string | Date | null): string | null {
  if (!meetingDate) return null;
  const d = new Date(meetingDate as any);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** 「YYYY-MM-DD 主题」；day 可以是已定好的 YYYY-MM-DD，或时间（按悉尼取日期） */
export function composeTitle(day: string | Date | null, topic: string): string {
  const d = typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : sydneyDay(day);
  return d ? `${d} ${topic}` : topic;
}
