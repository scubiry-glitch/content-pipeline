// runs/staged/prompts/interpret.ts — Stage 3 解读层 prompt（ADR-005 §6 Stage 3 / G4.1）
//
// 四路：people / knowledge / tension / meta，各一次调用；MN_STAGED_STAGE3_BRANCHES=2 时合并为两路
// （people+meta、knowledge+tension），每路的指令与输出字段原样拼接。
//
// 前缀共享：system prompt 对所有分路相同；user prompt = 共享前缀（转写 + 注册表 + 骨架）+ 本路任务。
// 这样 provider 支持前缀缓存时，四路调用只有「本路任务」部分是新的输入。
// 专家人设（expertProfileLoader，按 ROLE_TO_AXES 扩散到 axis）和装饰器（DECORATOR_FRAGMENTS）放在本路任务里。

import { DECORATOR_FRAGMENTS } from '../../promptTemplates/claudeCliFullPipeline.js';
import { renderTurn, type Stage0Result } from '../stage0.js';
import type { ResolvedSkeleton } from '../stage15.js';

export const STAGE3_PROMPT_VERSION = 'stage3@v1';

export type Stage3Branch = 'people' | 'knowledge' | 'tension' | 'meta';
export const STAGE3_BRANCHES: Stage3Branch[] = ['people', 'knowledge', 'tension', 'meta'];

/** 合并为 2 路时的分组（provider 不支持前缀缓存时省输入 token） */
export const STAGE3_MERGED_GROUPS: Stage3Branch[][] = [['people', 'meta'], ['knowledge', 'tension']];

export function planStage3Groups(branches: 2 | 4): Stage3Branch[][] {
  return branches === 2 ? STAGE3_MERGED_GROUPS.map((g) => [...g]) : STAGE3_BRANCHES.map((b) => [b]);
}

/** 读 MN_STAGED_STAGE3_BRANCHES（只认 2，其余一律 4） */
/**
 * 读 MN_STAGED_STAGE3_WARMUP（只认 1）：先单独跑第 1 路写入前缀缓存，再并行其余路。
 * 各路 user 共享同一前缀（标题 / Stage 0 / 骨架 / 转写稿），后几路可命中缓存。
 */
export function stage3WarmupFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = String(env.MN_STAGED_STAGE3_WARMUP ?? '').trim();
  if (v === '1') return true;
  if (v === '0') return false;
  // claude-cli 引擎（Anthropic 显式缓存）命中可靠 → 默认预热；glm 等实测不稳定 → 默认不预热
  return String(env.MN_STAGED_LLM ?? '').trim() === 'claude-cli';
}

/** 预热路结束后等待多久再并行其余路（毫秒）。智谱隐式缓存异步生效，官方建议稍等再发后续请求 */
export function stage3WarmupDelayFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.MN_STAGED_STAGE3_WARMUP_DELAY_MS ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function stage3BranchesFromEnv(env: NodeJS.ProcessEnv = process.env): 2 | 4 {
  return String(env.MN_STAGED_STAGE3_BRANCHES ?? '').trim() === '2' ? 2 : 4;
}

const BRANCH_LABEL: Record<Stage3Branch, string> = {
  people: '人物轴 · people',
  knowledge: '知识轴 · knowledge',
  tension: '张力轴 · tension',
  meta: '会议本身 · meta',
};

const REF = '{"name":"姓名","refId":"P:01 或 null"}';

const BRANCH_TASK: Record<Stage3Branch, { schema: string; rules: string }> = {
  people: {
    schema: `  "people": [{"person":${REF},"role":"本场角色（≤20字，如 拍板人/质疑者/执行者）","roleConfidence":0.0-1.0,"speechQuality":0.0-1.0,"entropyPct":0-100,"followedUp":被追问或被接话次数,"sampleQuotes":[{"turn":12,"quote":"逐字引文"}],"silence":[{"topic":"议题","state":"spoke|normal_silence|abnormal_silence|absent","anomalyScore":0.0-1.0}]}],
  "newCognition": [{"person":${REF},"before":"原先的看法","after":"本场之后的看法","trigger":"触发改变的内容","anchorTurns":[30],"quote":"逐字引文"}]`,
    rules: `- people：每位实际发言或被点名的人一条；speechQuality 看信息密度和是否推动结论，entropyPct 是发言内容的多样性（0–100）。
- silence：只列本场讨论过、此人与之相关却没说话的议题（abnormal_silence）或正常沉默；没有就给空数组。
- newCognition：只写有明确「改变看法」证据的，没有就输出空数组。`,
  },
  knowledge: {
    schema: `  "judgments": [{"localId":"J1","text":"可复用的判断（脱离本场也成立）","domain":"领域","generality":0.0-1.0,"anchorTurns":[8],"quote":"逐字引文","abstractedFrom":["D01"]}],
  "mentalModels": [{"localId":"M1","name":"心智模型名","invokedBy":${REF},"correctly":true|false|null,"outcome":"用它得出了什么","anchorTurns":[9],"quote":"逐字引文","supports":["D01","J1"]}],
  "biases": [{"localId":"B1","type":"偏误类型（如 确认偏误/锚定效应）","by":${REF},"severity":"low|med|high","mitigated":true|false,"mitigation":"如何缓解，可空","anchorTurns":[15],"quote":"逐字引文","affects":["D01","A01"]}],
  "counterfactuals": [{"localId":"F1","path":"被否掉的方案","rejectedBy":${REF},"trackingNote":"日后如何检验","validityCheckAt":"YYYY-MM-DD 或 null","anchorTurns":[22],"quote":"逐字引文","rejectedAt":["D01"]}],
  "facts": [{"subject":{"name":"主体","refId":"E:01 或 null"},"predicate":"谓词","object":"宾语（主体时用 {name, refId}）","anchorTurns":[5],"quote":"逐字引文","confidence":0.0-1.0}]`,
    rules: `- abstractedFrom 填骨架里的决策 D编号；supports 填骨架的 D编号或本次输出的 J编号；affects 填骨架的 D / A 编号；rejectedAt 填骨架的 D编号。没有对应就给空数组，不要编号。
- facts 是 主体-谓词-宾语 三元组，只收有信息量的事实（数字、关系、状态），主体尽量用主体注册表的 E:xx。`,
  },
  tension: {
    schema: `  "tensions": [{"localId":"T1","topic":"分歧议题","between":[${REF}],"intensity":0.0-1.0,"summary":"一句话说明分歧","anchorTurns":[40,41],"quote":"逐字引文","contests":["D01"]}],
  "consensus": [{"kind":"consensus|divergence","text":"共识或分歧点","supportedBy":[${REF}],"sides":[{"stance":"立场","reason":"理由","by":[${REF}]}],"anchorTurns":[42]}],
  "crossView": [{"claim":"某人的观点","by":${REF},"responses":[{"by":${REF},"stance":"support|oppose|neutral","text":"回应要点"}],"anchorTurns":[43]}],
  "focusMap": [{"person":${REF},"themes":["反复关注的主题"],"returnsTo":回到该主题的次数}]`,
    rules: `- tensions：只写有正面交锋证据的分歧；contests 填「有分歧但仍然通过」的骨架决策 D编号（会生成 contested_by 关系）。
- consensus 的 divergence 需要至少两方立场（sides）。`,
  },
  meta: {
    schema: `  "decisionQuality": {"overall":0.0-1.0,"clarity":0.0-1.0,"actionable":0.0-1.0,"traceable":0.0-1.0,"falsifiable":0.0-1.0,"aligned":0.0-1.0,"notes":["扣分原因"]},
  "necessity": {"verdict":"async_ok|partial|needed","suggestedDurationMin":整数或null,"reasons":["理由"]},
  "emotionCurve": [{"turn":12,"valence":-1.0~1.0,"intensity":0.0-1.0,"label":"情绪标签"}]`,
    rules: `- decisionQuality 针对骨架里的决策整体打分；没有决策时 overall 给 0 并在 notes 说明。
- emotionCurve 取 4–12 个有代表性的 turn，turn 必须是转写里的 #t 编号。`,
  },
};

export function buildStage3SystemPrompt(): string {
  return `你是会议纪要的「解读层分析器」。系统已经从转写里抽出了本场会议的事实骨架（决策 D / 承诺 C / 假设 A / 问题 Q / 风险 R / 陈述 K），你在骨架之上做解读，输出一个 JSON 对象。

## 通用规则
1. 只依据给出的转写和骨架，不要引入外部事实，不要输出跨会议的结论（历史趋势、是否推翻以前的决定等由系统另行计算）。
2. anchorTurns 填转写里 [#tN …] 的 N；quote 必须是这些 turn 里的原话逐字片段（≤80字）。找不到证据的条目不要输出。
3. 人物用 {name, refId}，refId 只能取人物注册表里的 P:xx，不确定填 null；主体 refId 只能取 E:xx。
4. 引用骨架节点时只能用下方骨架列表里出现过的编号（D01、A01 …），不要自造。
5. 没有数量要求：没有就输出空数组 / null，不要凑数。
6. 只输出 JSON，不要解释；只输出「本路任务」要求的字段。`;
}

/** 骨架列表：给 Stage 3 引用用的全局编号 + 摘要 + anchor */
export function renderSkeletonForStage3(sk: ResolvedSkeleton): string {
  const lines: string[] = [];
  const at = (a: number[]) => (a.length > 0 ? ` (#t${a.slice(0, 4).join(',')})` : '');
  for (const d of sk.decisions) lines.push(`${d.localId} [决策] ${d.title}${d.proposer?.name ? ` — 提出：${d.proposer.name}` : ''}${at(d.anchorTurns)}`);
  for (const c of sk.commitments) lines.push(`${c.localId} [承诺] ${c.text}${c.owner?.name ? ` — 负责：${c.owner.name}` : ''}${at(c.anchorTurns)}`);
  for (const a of sk.assumptions) lines.push(`${a.localId} [假设] ${a.text}${at(a.anchorTurns)}`);
  for (const q of sk.openQuestions) lines.push(`${q.localId} [问题] ${q.text}${at(q.anchorTurns)}`);
  for (const r of sk.risks) lines.push(`${r.localId} [风险] ${r.text}${at(r.anchorTurns)}`);
  for (const k of sk.claims) lines.push(`${k.localId} [陈述] ${k.text}${at(k.anchorTurns)}`);
  return lines.length > 0 ? lines.join('\n') : '（骨架为空）';
}

/**
 * 转写：默认全文；超过 maxChars 时保留骨架 anchor 前后 1 个 turn 的全文，其余 turn 截成前 60 字；
 * 仍超出时去掉非 anchor turn。返回 truncated 标记供 metadata 记录。
 */
export function renderTranscriptForStage3(
  stage0: Stage0Result,
  anchorTurns: Set<number>,
  maxChars: number,
): { text: string; truncated: boolean; chars: number } {
  const full = stage0.turns.map(renderTurn).join('\n');
  if (full.length <= maxChars) return { text: full, truncated: false, chars: full.length };
  const keep = new Set<number>();
  for (const n of anchorTurns) for (const k of [n - 1, n, n + 1]) keep.add(k);
  const shortened = stage0.turns
    .map((t) => (keep.has(t.n) ? renderTurn(t) : renderTurn({ ...t, text: t.text.length > 60 ? `${t.text.slice(0, 60)}…` : t.text })))
    .join('\n');
  if (shortened.length <= maxChars) return { text: shortened, truncated: true, chars: shortened.length };
  const anchorsOnly = stage0.turns.filter((t) => keep.has(t.n)).map(renderTurn).join('\n').slice(0, maxChars);
  return { text: anchorsOnly, truncated: true, chars: anchorsOnly.length };
}

/** 共享前缀（所有分路逐字相同） */
export function buildStage3SharedPrefix(args: {
  title: string;
  stage0: Stage0Result;
  skeleton: ResolvedSkeleton;
  transcript: string;
}): string {
  const { stage0 } = args;
  const speakerLines = stage0.speakers.map((s) => `${s.key} = ${s.label}${s.personRef ? ` (${s.personRef})` : ''}（发言占比 ${Math.round(s.speakingPct * 100)}%）`);
  const peopleLines = stage0.people.map((p) => `${p.ref} ${p.name}`);
  const entityLines = stage0.entities.map((e) => `${e.ref} ${e.name}${e.type ? ` [${e.type}]` : ''}`);
  return [
    `会议标题：${args.title || '（无标题）'}`,
    '',
    '## 说话人',
    speakerLines.length > 0 ? speakerLines.join('\n') : '（转写未标注说话人）',
    '',
    '## 人物注册表（refId）',
    peopleLines.length > 0 ? peopleLines.join('\n') : '（空）',
    '',
    '## 主体注册表（refId）',
    entityLines.length > 0 ? entityLines.join('\n') : '（空）',
    '',
    '## 骨架（只能引用这些编号）',
    renderSkeletonForStage3(args.skeleton),
    '',
    '## 转写',
    args.transcript,
  ].join('\n');
}

/** 装饰器片段：沿用 claude-cli 全流程的 DECORATOR_FRAGMENTS；未知名字原样列出 */
export function renderDecorators(decorators: string[]): string {
  const ds = decorators.filter((d) => d && d !== 'base');
  if (ds.length === 0) return '';
  return [
    '## 分析装饰器（按顺序应用）',
    ...ds.map((d, i) => `${i + 1}. ${d}${DECORATOR_FRAGMENTS[d] ? ` — ${DECORATOR_FRAGMENTS[d]}` : ''}`),
  ].join('\n');
}

/** 本路任务（拼在共享前缀之后） */
export function buildStage3BranchTask(args: {
  branches: Stage3Branch[];
  personaByAxis?: Record<string, string>;
  decorators?: string[];
}): string {
  const parts: string[] = ['', '---', `## 本路任务：${args.branches.map((b) => BRANCH_LABEL[b]).join(' + ')}`];
  const personas = Array.from(new Set(args.branches.map((b) => args.personaByAxis?.[b]).filter((x): x is string => !!x)));
  if (personas.length > 0) parts.push('', '## 专家视角', ...personas);
  const dec = renderDecorators(args.decorators ?? []);
  if (dec) parts.push('', dec);
  parts.push('', '## 输出格式（只输出这些字段）', '{', args.branches.map((b) => BRANCH_TASK[b].schema).join(',\n'), '}');
  parts.push('', '## 本路规则', ...args.branches.map((b) => BRANCH_TASK[b].rules));
  return parts.join('\n');
}
