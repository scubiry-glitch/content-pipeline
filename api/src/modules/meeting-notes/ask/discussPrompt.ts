// 研讨：「问」的多轮版。第 1 轮各自判断，第 2 轮交叉质疑，第 3 轮主理人归纳。
// 材料是一场会议（沿用「问」的原文 system，可命中 prompt cache）或一张卡片的原文（日报、深度研究、风险等）。
import { focusSection, meetingSystemPrompt, personaInstruction, type AskFocus, type AskMeetingBase, type AskPersona } from './askPrompt.js';

export type DiscussMaterial =
  | { kind: 'meeting'; base: AskMeetingBase; focus?: AskFocus | null }
  | { kind: 'note'; origin: string; title: string; text: string };

export interface DiscussTurn { round: number; name: string; text: string }

export const NOTE_TEXT_CAP = 6_000;
const TURN_CHAR_CAP = 2_000;

const NOTE_RULES = [
  '回答规则：',
  '- 用中文，直接回答，不要寒暄，不要复述问题。',
  '- 依据优先来自上面的材料；材料里没有、靠行业常识或推断得出的，要明说是推断。',
  '- 不编造材料里没有的数字、人名和决定。',
].join('\n');

export function discussSystemPrompt(m: DiscussMaterial): string {
  if (m.kind === 'meeting') return meetingSystemPrompt(m.base);
  return [`# 研讨材料（${m.origin}）：${m.title}`, m.text.slice(0, NOTE_TEXT_CAP), '---', NOTE_RULES].join('\n\n');
}

const material = (m: DiscussMaterial) => (m.kind === 'meeting' ? '会议原文' : '研讨材料');
const clip = (s: string) => (s.length > TURN_CHAR_CAP ? s.slice(0, TURN_CHAR_CAP) + '……' : s);
const record = (turns: DiscussTurn[]) => turns.map((t) => `【${t.name}】${clip(t.text)}`).join('\n\n');

/** 某位回答者某一轮的输入；第 2 轮只看第 1 轮，第 3 轮看全部记录 */
export function discussTurnPrompt(input: {
  material: DiscussMaterial;
  persona: AskPersona;
  topic: string;
  round: 1 | 2 | 3;
  prior: DiscussTurn[];
}): string {
  const { persona, topic, round, prior } = input;
  const m = input.material;
  const who = round === 3 && persona.kind !== 'expert'
    ? '你是本次研讨的主持人，立场中立，只做归纳，不加入新的观点。'
    : personaInstruction(persona, material(m));
  const parts = [`## 回答者\n${who}`];
  const focus = m.kind === 'meeting' ? focusSection(m.base, m.focus) : '';
  if (focus) parts.push(focus);
  parts.push(`## 研讨议题\n${topic.trim()}`);
  if (round === 1) {
    parts.push('请给出你的判断：先用一句话给结论，再列依据（引用材料），最后说出你最没把握的一点。300 字以内。');
  } else if (round === 2) {
    const first = prior.filter((t) => t.round === 1);
    const own = first.filter((t) => t.name === persona.name);
    parts.push(`## 第一轮各方观点\n${record(first.filter((t) => t.name !== persona.name))}`);
    if (own.length) parts.push(`## 你自己第一轮的观点\n${record(own)}`);
    parts.push('现在是交叉质疑：指出你最不同意的一位及理由；如果都同意，补充他们遗漏的风险或反例。200 字以内，不要重复自己第一轮的话。');
  } else {
    parts.push(`## 研讨记录\n${[1, 2].map((r) => {
      const ts = prior.filter((t) => t.round === r);
      return ts.length ? `### 第 ${r} 轮\n${record(ts)}` : '';
    }).filter(Boolean).join('\n\n')}`);
    parts.push([
      '你是本次研讨的主理人，请归纳，严格按以下小节输出：',
      '### 结论',
      '### 分歧',
      '（仍未取得一致的点，写明谁持什么立场）',
      '### 待验证的前提',
      '（结论成立依赖、但还没被证实的事；写清怎样验证）',
      '### 下一步',
      '（谁、做什么、何时回看）',
      '总长 400 字以内。',
    ].join('\n'));
  }
  return parts.join('\n\n');
}
