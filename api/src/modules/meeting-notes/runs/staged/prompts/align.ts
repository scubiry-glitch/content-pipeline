// runs/staged/prompts/align.ts — Stage 2 跨会议对齐判定 prompt（ADR-005 §6 Stage 2 / G2.2）
//
// 原则：
//  - 只做判定：给定本场骨架节点（D01/C01…）和代码召回的历史候选（H01…），判断它们之间的 L2 关系
//  - 每条关系必须引用本场 turn（anchorTurns），引文逐字
//  - 不确定就不输出；不要为了凑数编造关系；不输出任何状态 / 计数（由系统按边派生）

import { LOGIC_INSTRUCTION } from '../stageLogic.js';

export const ALIGN_PROMPT_VERSION = 'stage2@v3';

/** ADR §4.4 L2 关系：src / dst 允许的节点类别（'meeting' 表示本场会议本身，用 "M"） */
export const L2_RULES: Record<string, { src: string[]; dst: string[]; hint: string }> = {
  progresses: { src: ['meeting'], dst: ['commitment'], hint: '本场汇报了旧承诺的进展（attrs.progress 0–1，attrs.newDue 新截止日 YYYY-MM-DD 可选）' },
  completes: { src: ['meeting'], dst: ['commitment'], hint: '本场明确说旧承诺已经完成' },
  cancels: { src: ['meeting'], dst: ['commitment'], hint: '本场明确取消 / 放弃了旧承诺' },
  based_on: { src: ['decision'], dst: ['decision'], hint: '本场决策 D 建立在旧决策之上' },
  reaffirms: { src: ['decision'], dst: ['decision'], hint: '本场决策 D 再次确认了旧决策（内容基本相同）' },
  supersedes: { src: ['decision'], dst: ['decision'], hint: '本场决策 D 推翻 / 取代了旧决策（attrs.reason 必填）' },
  confirms: { src: ['meeting'], dst: ['assumption'], hint: '本场出现的事实证实了旧假设（attrs.evidenceGrade A–D）' },
  falsifies: { src: ['meeting'], dst: ['assumption'], hint: '本场出现的事实证伪了旧假设（attrs.evidenceGrade A–D）' },
  re_raises: { src: ['meeting'], dst: ['question'], hint: '旧的未决问题在本场又被提出' },
  resolves: { src: ['decision'], dst: ['question'], hint: '本场决策 D 解决了旧的未决问题' },
  reuses: { src: ['meeting'], dst: ['judgment'], hint: '本场讨论引用 / 套用了旧判断' },
  validates: { src: ['meeting'], dst: ['counterfactual'], hint: '本场事实表明当初被否掉的路径其实是对的' },
  invalidates: { src: ['meeting'], dst: ['counterfactual'], hint: '本场事实表明当初否掉这条路径是对的' },
  same_as: { src: ['commitment', 'decision', 'assumption', 'question'], dst: ['same'], hint: '本场节点与旧节点是同一件事（类别必须相同）' },
};

export const L2_RELS = Object.keys(L2_RULES);

export function buildAlignSystemPrompt(): string {
  const rules = L2_RELS.map((rel) => {
    const r = L2_RULES[rel];
    const src = r.src.includes('meeting') ? 'M' : r.src.map((s) => SRC_PREFIX[s]).join('/');
    const dst = r.dst[0] === 'same' ? '同类 H' : `H(${r.dst.join('/')})`;
    return `   - ${rel}：${src} → ${dst}。${r.hint}`;
  }).join('\n');
  return `你是会议纪要的「跨会议对齐判定器」。给你本场会议抽出的节点、以及系统从历史会议里召回的候选（H01、H02…），判断本场与这些历史候选之间的关系，输出一个 JSON 对象。

## 输出格式（只输出 JSON，不要解释）
{
  "relations": [
    {"rel":"progresses","src":"M","dst":"H01","anchorTurns":[12],"quote":"逐字引文","confidence":0.0-1.0,"attrs":{"progress":0.5,"newDue":"2026-06-30"}},
    {"rel":"reaffirms","src":"D01","dst":"H03","anchorTurns":[20],"quote":"逐字引文","confidence":0.8}
  ]
}

## 规则
1. 只能使用下列 rel，src / dst 类型必须匹配（M 表示本场会议本身；D/C/A/Q 是本场节点的 localId；H 是历史候选标签）：
${rules}
2. anchorTurns 必填：填本场转写里 [#tN …] 的 N，指向支撑这条关系的本场发言；找不到本场证据的不要输出。
3. quote 必须是对应 turn 里的原话逐字片段（≤80字），不要改写。
4. confidence 表示你对这条关系成立的把握。完成 / 取消 / 推翻 / 证实 / 证伪这类结论性关系，只有本场发言说得很明确时才给高分。
5. 只判断给出的候选，不要编造新的 H 标签；没有关系就输出 {"relations": []}。不要为了凑数输出关系。
6. 即使本场没有新承诺，也逐项核对旧承诺的交付物、委托方、批次和验收范围。可同时汇报多项，分批验收只更新对应部分。需要能从引文和上下文唯一确定对应交付。同项目、同名、同一汇报人不足以认定履约。提议移交不能当作已移交，普通汇报不能重开已结束事项。
7. 不要输出任何状态、计数或趋势，这些由系统根据关系自动计算。${LOGIC_INSTRUCTION}`;
}

const SRC_PREFIX: Record<string, string> = { decision: 'D', commitment: 'C', assumption: 'A', question: 'Q' };
