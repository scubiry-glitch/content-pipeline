// api/src/modules/meeting-notes/ask/askPrompt.ts
// P6.18「问」：纯函数，把会议上下文 + 回答者设定 + 聚焦片段 + 历史拼成 Claude CLI 的 system / stdin。
// 会议原文放在 system 最前面且与回答者无关，同一场会问不同对象时能命中 prompt cache。

export type AskRespondent =
  | { kind: 'meeting' }
  | { kind: 'participant'; id: string }
  | { kind: 'person'; personId: string }
  | { kind: 'expert'; expertId: string };

export interface AskFocus {
  /** topic / decision / action / tension / consensus / person / transcript … 只用于提示语 */
  kind: string;
  title: string;
  text?: string;
  turns?: number[];
}

export interface AskTurn { n: number; speaker: string | null; text: string }

export interface AskMeetingBase {
  id: string;
  title: string;
  date: string | null;
  turns: AskTurn[];
  /** 原稿标签 → 展示名（含角色） */
  speakerNames: Record<string, string>;
  /** 分析摘要（scqa 等），已序列化 */
  analysisDigest: string;
}

export interface AskPersona {
  /** 回答者展示名 */
  name: string;
  /** meeting / participant / person / expert */
  kind: AskRespondent['kind'];
  /** 写给模型的角色设定段 */
  brief: string;
  /** 本场原稿标签（参会人才有），用于在原文里定位其发言 */
  rawLabel?: string | null;
}

export interface AskHistoryItem { role: 'user' | 'assistant'; content: string }

export const TRANSCRIPT_CHAR_CAP = 160_000;
const HISTORY_ITEMS_CAP = 12;
const HISTORY_ITEM_CHAR_CAP = 4_000;
const FOCUS_TEXT_CAP = 4_000;

export function formatTranscript(base: AskMeetingBase, cap = TRANSCRIPT_CHAR_CAP): string {
  const lines: string[] = [];
  let used = 0;
  for (const t of base.turns) {
    const who = t.speaker ? (base.speakerNames[t.speaker] ? `${t.speaker}（${base.speakerNames[t.speaker]}）` : t.speaker) : '—';
    const line = `#T${t.n} ${who}：${t.text}`;
    if (used + line.length > cap) {
      lines.push(`……（原文过长，其后 ${base.turns.length - lines.length} 段省略）`);
      break;
    }
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join('\n');
}

const RULES = [
  '回答规则：',
  '- 用中文，直接回答，不要寒暄，不要复述问题。',
  '- 引用会议原话时标注段号，格式 #T123；没有原文依据的推断要明说是推断。',
  '- 不编造会议里没有出现的数字、人名和决定。',
  '- 篇幅按问题需要，默认 300 字以内。',
].join('\n');

/** material：回答依据的称呼，会议追问为「会议原文」，研讨材料为卡片原文 */
export function personaInstruction(p: AskPersona, material = '会议原文'): string {
  switch (p.kind) {
    case 'meeting':
      return `你是这场会议的分析助手，基于上面的原文和分析结果回答用户的追问。`;
    case 'expert':
      return [
        `请以专家「${p.name}」的视角回答。以下是这位专家的设定，回答时遵循其思维方式与语气，但事实只能来自${material}：`,
        p.brief,
      ].join('\n');
    default:
      return [
        `这是一次【模拟】：请以「${p.name}」的身份和立场回答，用第一人称。`,
        p.rawLabel ? `此人在本场原文里的标签是「${p.rawLabel}」，先找出他自己的发言，作为立场的主要依据。` : '此人不在本场发言人中，立场依据见下面的资料。',
        '要求：立场、关切和说话方式贴近此人的实际记录；资料没有覆盖的问题，明确说「从现有记录看不出我的态度」，不要替他表态。',
        '回答开头不用声明模拟，界面已标注。',
        p.brief ? `此人资料：\n${p.brief}` : '',
      ].filter(Boolean).join('\n');
  }
}

/** 会议原文 + 分析摘要 + 回答规则；与回答者无关，同一场会可命中 prompt cache */
export function meetingSystemPrompt(base: AskMeetingBase): string {
  return [
    `# 会议：${base.title}${base.date ? `（${base.date}）` : ''}`,
    '## 原文（#T 段号）',
    formatTranscript(base),
    base.analysisDigest ? `## 分析结果摘要\n${base.analysisDigest}` : '',
    '---',
    RULES,
  ].filter(Boolean).join('\n\n');
}

/** 聚焦片段（张力、决定等）及其相关原文；没有标题时返回空串 */
export function focusSection(base: AskMeetingBase, f: AskFocus | null | undefined): string {
  if (!f || !f.title) return '';
  const turns = (f.turns ?? []).filter((n) => Number.isInteger(n) && n > 0).slice(0, 40);
  const quoted = turns.length
    ? turns.map((n) => base.turns.find((t) => t.n === n)).filter(Boolean)
      .map((t) => `#T${t!.n} ${t!.speaker ?? '—'}：${t!.text}`).join('\n')
    : '';
  return [
    `## 本次聚焦（${f.kind}）：${f.title}`,
    f.text ? f.text.slice(0, FOCUS_TEXT_CAP) : '',
    quoted ? `相关原文：\n${quoted}` : '',
  ].filter(Boolean).join('\n');
}

export function buildAskPrompt(input: {
  base: AskMeetingBase;
  persona: AskPersona;
  question: string;
  focus?: AskFocus | null;
  history?: AskHistoryItem[];
}): { system: string; stdin: string } {
  const { base, persona, question } = input;
  const parts: string[] = [`## 回答者\n${personaInstruction(persona)}`];
  const focus = focusSection(base, input.focus);
  if (focus) parts.push(focus);
  const hist = (input.history ?? [])
    .filter((h) => (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string' && h.content.trim())
    .slice(-HISTORY_ITEMS_CAP);
  if (hist.length) {
    parts.push('## 之前的对话\n' + hist.map((h) => `${h.role === 'user' ? '用户' : persona.name}：${h.content.slice(0, HISTORY_ITEM_CHAR_CAP)}`).join('\n\n'));
  }
  parts.push(`## 用户的问题\n${question.trim()}`);
  return { system: meetingSystemPrompt(base), stdin: parts.join('\n\n') };
}

export function parseRespondent(raw: unknown): AskRespondent | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() && v.length <= 200 ? v.trim() : null);
  switch (r.kind) {
    case 'meeting': return { kind: 'meeting' };
    case 'participant': { const id = str(r.id); return id ? { kind: 'participant', id } : null; }
    case 'person': { const personId = str(r.personId); return personId ? { kind: 'person', personId } : null; }
    case 'expert': { const expertId = str(r.expertId); return expertId ? { kind: 'expert', expertId } : null; }
    default: return null;
  }
}
