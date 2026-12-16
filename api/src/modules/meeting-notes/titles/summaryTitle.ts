// titles/summaryTitle.ts — 用会议分析摘要给“通用会议名”起主题标题
//
// 背景：飞书快速会议导出的文件名都是“赵一濛(千丈松)的快速会议”，清洗文件名也区分不了；
// staged 分析已经产出摘要（summary.decision = 本场核心结论），用它提炼 6–24 字的主题即可。
// 只处理通用会议名；具体标题不动。原标题备份到 metadata.originalTitle（与 rename-meeting-titles.ts 同一字段，可回滚）。

import { titleCore } from '../dedupe/sameMeeting.js';

const GENERIC = /^untitled(?:[ _-]*\d+)?$|(?:快速会议|预定的会议|个人会议室|洽谈室|语音通话)(?:[\s\d年月日_()时间轴-]*)$|^(?:meeting(?:[\s_-]|$)|test(?:[\s_-]|$))|^(?:会议|会议纪要|文件)$|(?:^|微信|电话|会谈|沟通|\d)录音(?:文件|文本)?[\s\d_-]*$/i;
const MIN_LEN = 6;
const MAX_LEN = 24;

export interface TitleNames { people?: string[]; entities?: string[] }
const editedExport = /[\s_（(-]*(逐字稿|整理稿|纪要)[\s_（(·-]*(清理删节版|删节版|删减版|脱敏版|清理版|校订版|精简版|整理版)[\s_）)-]*$/u;
const editedCopy = /\(整理版(?:·(\d{1,3}))?\)(?:\s*\((\d{1,3})\))?$/u;
// Archive imports prepend a content fingerprint. It is provenance, never a display topic.
const importFingerprint = /^(?:[a-f\d]{16}|[a-f\d]{64})[-_](?=20\d{6}(?:\d{6})?[-_])/iu;
const recordingFile = /^(?:20\d{12}|20\d{2}-\d{2}-\d{2})[\s_-]+(?:.*?[\s_-]+)?(逐字稿文本|转写原文版)[_-]\d+(?:\s*\(\d+\))?(?:\.(?:txt|md|docx?|pdf))?$/iu;
function recordingMaterial(title: string): string | undefined {
  const value = String(title ?? '').normalize('NFKC').trim().replace(importFingerprint, '');
  if (/^(?:20\d{6}(?:\d{6})?|20\d{2}-\d{2}-\d{2})[\s_-]+.+[\s_-]+全文转写[\s_-]+Get笔记(?:\.(?:md|txt|docx?|pdf))?$/iu.test(value)) return '转写原文版';
  return recordingFile.exec(value)?.[1];
}
function cleanTitleCore(title: string): string {
  const cleaned = String(title ?? '').normalize('NFKC').replace(/\.(txt|md|docx?|pdf)$/i, '')
    .replace(/^逐字稿[\s_-]+(?=\d{8,14}[\s_-]|\d{4}-\d{2}-\d{2}[\s_-])/u, '')
    .replace(/[ _-]+v\d+$/i, '')
    .replace(editedExport, '')
    .replace(editedCopy, '')
    .replace(/[\s(_·-]*(?:清理删节版|删节版|删减版|脱敏版|清理版|校订版|精简版)[\s)_-]*$/u, '')
    .replace(/[\s(_-]*整理稿[\s)_-]*$/u, '')
    .replace(/[（(](?:完整逐字稿|逐字稿|修订纪要|纪要)(?:\s*v\d+)?[）)]$/i, '');
  return titleCore(cleaned).trim();
}

/** Existing daily digest workflow handles generic recording/export names. */
export function isGenericExportTitle(title: string): boolean {
  const core = cleanTitleCore(title);
  return importFingerprint.test(String(title ?? '').normalize('NFKC').trim()) || !!recordingMaterial(title) || !core || GENERIC.test(core);
}

const meetingForm = /(?:快速会议|(?:预定的|预订的)会议|个人会议室|洽谈室|语音通话|(?:业务|工作|日常|例行|线上|线下)?(?:碰头|沟通|对接|座谈|会谈|会面|交流|会晤|洽谈|讨论)(?:会议|会)?|例会|会议)$/u;
const organisation = /^[\p{Script=Han}a-z\d·]{2,32}(?:集团|控股|公司|银行|分行|支行|研究院|大学|医院|委员会|事业部|事务所|中心|人社厅|住建厅)$/u;
const topicWords = /关于|围绕|如何|是否|方案|项目|评审|规划|试点|预算|收费|采购|收购|签约|复盘|迁移|改造|落地|上线|交付|推进|风险|融资|估值|定价|授信|审批|招聘|培训|训练|盘活|治理|计算|成本|收益|客群|隐私|产品|库存|房贷|租赁|政策|数据共享|需求|供给|价格|利率|成交|住房/u;
const compact = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s_]/gu, '');

/** Report which evidence is missing when a title identifies attendees or its export template only. */
export function topicTitleIssue(title: string, names: TitleNames = {}): 'title_parties_only' | 'title_meeting_template' | null {
  if (importFingerprint.test(String(title ?? '').normalize('NFKC').trim()) || recordingMaterial(title)) return 'title_meeting_template';
  const core = cleanTitleCore(title);
  const projectUpdate = /^([\p{L}\d ]{0,24})项目(?:(?:进度|进展)(?:汇报|同步)?会(?:议)?|例会)$/u.exec(core);
  if (projectUpdate && !topicWords.test(projectUpdate[1])) return 'title_meeting_template';
  const form = core.match(meetingForm)?.[0];
  const subject = compact((form ? core.slice(0, -form.length) : core).replace(/(?:业务|工作)?(?:合作|洽谈|交流|对接|沟通)(?:事宜)?$/u, '').replace(/的$/u, ''));
  const known = [...(names.people ?? []), ...(names.entities ?? [])].filter(n => typeof n === 'string' && n.trim().length >= 2).map(compact);
  // A speaker and the format of a closing address do not identify its subject.
  const address = /^(?:(\d{6})[ _-]*)?(.{0,35}?)(?:的\s*)?(?:[Qq][1-4]\s*)?(?:述职会)?总结发言$/u.exec(core);
  if (address) {
    const speaker = address[2].trim();
    if (!speaker || known.includes(compact(speaker)) || (address[1] && /^[A-Z][a-z]+(?: [A-Z][a-z]+)?$/u.test(speaker))) {
      return 'title_meeting_template';
    }
  }
  // Mask whole registered names before splitting. A name can itself contain 和 or a topic word.
  let remainder = subject;
  for (const n of [...new Set(known)].sort((a, b) => b.length - a.length)) remainder = remainder.replaceAll(n, '@');
  if (!core || !subject || (GENERIC.test(core) && !form)) return 'title_meeting_template';
  const owner = /^([^:：，,]+?)的(?:快速会议|个人会议室)$/u.exec(core)?.[1]?.replace(/\([^()]*\)$/u, '');
  if (owner && !/(?:关于|围绕|针对)/u.test(owner) && (!topicWords.test(owner) || /(?:团队|部门|小组|集团|银行)$/u.test(owner))) return 'title_meeting_template';
  if (form && GENERIC.test(core) && !topicWords.test(remainder)) return 'title_meeting_template';
  // A visit describes the occasion. Require an identifiable host and visitor before flagging it.
  const visit = remainder.split(/接待|拜访|拜会|会见/u);
  if (visit.length === 2 && visit.every(label => {
    const party = label.replace(/(?:领导|一行|代表团)$/u, '');
    return /^(?:@?(?:董事长|行长|总经理|厅长|局长)|@|[省市区县]?(?:文旅厅|文旅局|住建厅|人社厅))$/u.test(party)
      || (!topicWords.test(party) && organisation.test(party));
  })) return 'title_parties_only';
  // Exported bilateral agendas sometimes substitute a broad field for the subject.
  // Preserve a concrete topic before the suffix, e.g. 算力采购 AI 专题会.
  const aiSession = /(?:的)?(?:ai|人工智能)专题(?:会)?$/u.exec(remainder);
  if (aiSession) {
    const prefix = remainder.slice(0, aiSession.index);
    if (!prefix) return 'title_meeting_template';
    const pair = prefix.split(/(?<=[\p{Script=Han}@])[x×](?=[\p{Script=Han}@])/u);
    if (pair.length === 2 && pair.every(p => /^(?:@|[\p{Script=Han}]{2,4})$/u.test(p) && !topicWords.test(p))) return 'title_parties_only';
    remainder = prefix;
  }
  const parties = remainder.split(/(?:[与和及、&×+/]|对话)/u);
  const unlabelled = parties.map(p => p.replace(/[@()·-]/gu, ''));
  if (unlabelled.every(p => !p)) return 'title_parties_only';
  if (unlabelled.some(p => topicWords.test(p) || /[:：，,？?]/u.test(p))) return null;
  const identifiable = (p: string) => !p || organisation.test(p);
  if (unlabelled.every(identifiable)) return 'title_parties_only';
  // Short counterpart labels may be absent from the registry, e.g. 贝壳与江苏银行.
  // Require a separately identifiable party. Two arbitrary short nouns may be a genuine topic.
  const shortLabel = (p: string) => /^[\p{Script=Han}]{2,4}$|^[a-z][a-z\d.]{1,15}$/u.test(p);
  if (parties.length > 1 && unlabelled.some(identifiable) &&
      unlabelled.every(p => identifiable(p) || shortLabel(p))) return 'title_parties_only';
  return null;
}

export function needsTopicTitle(title: string, names: TitleNames = {}): boolean {
  return topicTitleIssue(title, names) !== null;
}

export function titleProtected(meta: any): boolean {
  const source = String(meta?.titleSource ?? '').toLowerCase();
  return meta?.titleLocked === true || meta?.manualTitle === true || ['user','manual','human','edited','人工'].includes(source);
}

/** Preserve the import variant so several records of the same meeting remain distinguishable. */
export function titleVariant(title: string): string {
  const recording = recordingMaterial(title);
  if (recording) return recording === '逐字稿文本' ? '（逐字稿）' : '（转写原文版）';
  const value = String(title).replace(/\.(txt|md|docx?|pdf)$/i, '');
  const minutesTranscript = /纪要逐字稿(?:\((\d{1,3})\))?$/u.exec(value.normalize('NFKC').trim());
  if (minutesTranscript) return minutesTranscript[1] ? `（纪要逐字稿·${minutesTranscript[1]}）` : '（纪要逐字稿）';
  if (/^逐字稿[\s_-]+.+[\s_-]+整理版$/u.test(value)) return '（逐字稿·整理版）';
  const edited = editedExport.exec(value);
  if (edited) return '（' + edited[1] + '·' + edited[2] + '）';
  const copy = editedCopy.exec(value.normalize('NFKC').trim());
  if (copy) return copy[1] || copy[2] ? `（整理版·${copy[1] || copy[2]}）` : '（整理版）';
  const attached = /(?:会议|例会)(逐字稿|纪要)$/u.exec(value);
  if (attached) return '（' + attached[1] + '）';
  const match = /(?:[_ -]|^)(纪要|逐字稿)(?:[_ -](完整版|v\d+))?[_ -]*$/i.exec(value);
  if (!match) return '';
  return match[2] === '完整版' ? '（完整逐字稿）' : `（${match[1]}${match[2] ? ' '+match[2] : ''}）`;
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
  // Some edited closing addresses prefix the speaker with YYMMDD.
  const shortDay = /^(2\d)(\d{2})(\d{2})[ _-]*(?=[\p{L}])/u.exec(s.trim());
  if (shortDay && /总结发言$/u.test(cleanTitleCore(s))) return valid('20' + shortDay[1], shortDay[2], shortDay[3]);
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
