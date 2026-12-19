import { summaryActionLimit } from './actionOverflow.js';
import { promote } from './attendance.js';
import { reviewedNames } from './attendanceWorker.js';
// runs/staged/stage5.ts — Stage 5 渲染（ADR-005 §6 Stage 5 / §9.1 View A / §9.3 wiki / G4.2）
//
// 由模板生成（纯代码）：
//   - assets.metadata.analysis：View A schema（与 composeAnalysis.AnalysisObject 相同）。
//     summary 的决议 / 行动项 / 风险 / metrics 来自 Stage 1 骨架；newCognition / crossView / tension /
//     consensus / focusMap 直接映射 Stage 3 的输出（G4.1 没有落库的 newCognition / crossView 在这里第一次使用）；
//     Stage 3 某一路失败时，该路字段回落 composeAnalysisFromAxes（复用其映射）
//   - sourceEntry：9 段结构（与 claude-cli / oneshot 的 sources/meeting/<slug>/_index.md 同形）
//   - wiki 主体页：entities/<subtype>/<entity_id>.md（文件名 = entity_id，不再用 LLM 给的名字 slugify），
//     每场会议一个 block（meeting-<id8>），重跑只替换本场 block
// 由 LLM 生成（1 次小调用，输入是结构化结果，不含转写）：tldr、SCQA、决议叙述。
//   失败 / 不可解析时保留模板结果；MN_STAGED_STAGE5_NARRATIVE=0 关闭。
// 写 wiki 需要调用方显式传 wikiRoot（runEngine 按 workspace 解析）；不传则只写 analysis。

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { MeetingNotesDeps } from '../../types.js';
import { safeJsonParse } from '../../axes/_shared.js';
import { normalizeName } from '../../parse/nameNormalize.js';
import { narrativeText } from '../../parse/narrativeText.js';
import { groundedTitle, saveStagedTitle, titleNames, type TitlePhrase, type TitleStatus } from '../../titles/stagedTitle.js';
import { repairStagedTitle, stagedTitleEvidence, type TitleRepairState } from '../../titles/stagedTitleRepair.js';
import { needsTopicTitle, titleProtected } from '../../titles/summaryTitle.js';
import { readConfirmedMeetingPeople } from '../../l3/meetingViewRows.js';
import { applyParticipantFallback, loadKnownParticipantLabels, type KnownParticipantLabel } from '../participantFallback.js';
import { logger } from '../../../../db/logger.js';
import { quoteMatches } from './stage4.js';
import {
  composeAnalysisFromAxes,
  persistAnalysisToAsset,
  type AnalysisObject,
  type AnalysisSummaryScqa,
  type AnalysisSummaryMetrics,
} from '../composeAnalysis.js';
import { persistClaudeWiki, withWikiGeneratedBy } from '../persistClaudeWiki.js';
import {
  parseFrontmatter,
  renderFrontmatter,
  upsertBlock,
  wrapBlock,
  writeFileAtomic,
  type WikiFrontmatter,
  type WikiBlockMeta,
} from '../../../../kernel/wiki/index.js';
import { hasAttendanceEvidence, meetingChannelPerson, type Stage0Result } from './stage0.js';
import type { ResolvedSkeleton, ResolveResult, RosterLike } from './stage15.js';
import type { Stage3Output, Stage3Result, S3Ref } from './stage3.js';
import type { Stage3Branch } from './prompts/interpret.js';

export const STAGE5_PROMPT_VERSION = 'stage5@v2';
const GEN = 'staged';

// ---------- 人物 ----------

type AnyRef = { name?: string | null; refId?: string | null; personId?: string | null } | null | undefined;

export interface PersonResolver {
  /** 人物引用 → person_id；未解析时退回名字（View A 对非 uuid 直接显示文本） */
  idOf(r: AnyRef): string;
  /** 人物引用 → 显示名 */
  nameOf(r: AnyRef): string;
  /** person_id（或名字）→ 显示名 */
  nameById(id: string | null | undefined): string;
}

const nameKey = (s: string) => normalizeName(s).toLowerCase().replace(/\s+/g, '');

export function makePersonResolver(
  stage0: Pick<Stage0Result, 'people' | 'refMap'> & Partial<Pick<Stage0Result, 'speakers'>>,
  roster: Pick<RosterLike, 'resolve' | 'match'> | null | undefined,
): PersonResolver {
  const nameIdx = new Map<string, string>();
  const byId = new Map<string, string>();
  for (const p of stage0.people) {
    byId.set(p.id, p.name);
    for (const n of [p.name, ...p.aliases]) {
      const k = nameKey(String(n ?? ''));
      if (k && !nameIdx.has(k)) nameIdx.set(k, p.id);
    }
  }
  const resolveId = (r: AnyRef): string | null => {
    if (!r) return null;
    const channel = meetingChannelPerson(stage0.speakers, r.name, roster);
    if (channel !== undefined) return channel;
    if (r.personId) return r.personId;
    if (r.refId && stage0.refMap.people[r.refId]) return stage0.refMap.people[r.refId];
    const name = String(r.name ?? '').trim();
    if (!name) return null;
    try {
      const hit = roster?.resolve(name);
      if (hit) return hit;
    } catch { /* roster 失败按未解析处理 */ }
    return nameIdx.get(nameKey(name)) ?? null;
  };
  return {
    idOf: (r) => resolveId(r) ?? String(r?.name ?? '').trim(),
    nameOf: (r) => {
      const n = String(r?.name ?? '').trim();
      if (n) return n;
      const id = resolveId(r);
      return id ? byId.get(id) ?? id : '';
    },
    nameById: (id) => (id ? byId.get(id) ?? id : ''),
  };
}

// ---------- analysis（View A）----------

const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());
const uniq = (xs: string[]) => Array.from(new Set(xs.filter(Boolean)));
const toDate = (v: unknown): string => {
  const t = s(v);
  return /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : '—';
};

function speakerOfQuote(stage0: Pick<Stage0Result, 'turns' | 'speakers'> | null, anchors: number[], quote: string): string {
  if (!stage0) return '';
  const hits = stage0.turns.filter(t => anchors.includes(t.n) && quoteMatches(quote, [t.text]));
  const speakers = new Set(hits.map(t => t.speaker));
  if (speakers.size !== 1) return '';
  return stage0.speakers.find(person => person.key === hits[0].speaker)?.label || '';
}

/** 把原始说话人标签规范化成花名册规范名（别名→canonical）；解析不出则原样返回 */
function canonName(people: PersonResolver, label: string): string {
  const l = s(label);
  if (!l) return '';
  try {
    const id = people.idOf({ name: l } as any);
    const canon = id ? people.nameById(id) : '';
    if (canon && !/^[0-9a-f]{8}-[0-9a-f]{4}/i.test(canon)) return canon;
  } catch { /* 解析失败用原始标签 */ }
  return l;
}

export interface RenderAnalysisArgs {
  base: AnalysisObject | null;
  skeleton: ResolvedSkeleton;
  stage3: Stage3Output | null;
  okBranches: Stage3Branch[];
  people: PersonResolver;
  stage0?: Pick<Stage0Result, 'turns' | 'speakers'> | null;
  runId?: string;
}

export function renderStagedAnalysis(args: RenderAnalysisArgs): AnalysisObject {
  const { base, skeleton: sk, people } = args;
  console.log('[stage5] renderStagedAnalysis v3 loaded · speakers=', args.stage0?.speakers?.length ?? 0, 's3people=', args.stage3?.people?.length ?? 0);
  const ok = (b: Stage3Branch) => !!args.stage3 && args.okBranches.includes(b);
  const o = args.stage3;

  // 参会人：stage0.speakers（有 personId 用规范名，否则用规范化后的标签）
  // 过滤：纪要小节标题误判的伪 speaker（「关键决策：」等冒号行被当成说话人）
  const SECTION_HINT = /(会议图片|引用|决策|问题|依据|议程|纪要|记录|总结|摘要|名单|出席|参会|背景|目标|议题|结论|风险|行动|下一步|备注|附[件录]|开场|收尾|要点)/;
  // 匿名说话人标签 → 真名绑定：Stage 3 LLM 从上下文推断的 speakerLabels（说话人1 → 赵一濛）
  const labelBinding = new Map<string, string>();
  for (const p of o?.people ?? []) {
    const nm = canonName(people, s(p.person.name));
    if (!nm) continue;
    for (const lb of p.speakerLabels ?? []) {
      const speaker = args.stage0?.speakers.find(s => s.label === lb);
      const source = args.stage0;
      if (!source || !speaker || labelBinding.has(lb)) continue;
      if (source.turns.some(t => t.speaker === speaker.key && (t.text.includes('我是' + nm) || t.text.includes('我叫' + nm)))) labelBinding.set(lb, nm);
    }
  }
  const seenP = new Set<string>();
  const participants: Array<{ id: string; name: string }> = [];
  for (const sp of args.stage0?.speakers ?? []) {
    if (!sp.personId && !(sp.speakingPct > 0)) continue;
    const rawName = sp.personId ? people.nameById(sp.personId)
      : labelBinding.get(sp.label) || canonName(people, sp.label) || '';
    if (rawName && SECTION_HINT.test(rawName)) continue;
    const name = rawName;
    const id = sp.personId ?? (people.idOf({ name }) || name);
    if (!name || seenP.has(id) || seenP.has(name)) continue;
    seenP.add(id);
    seenP.add(name);
    participants.push({ id, name });
  }
  // 回退与合并：纪要类无逐字标签（stage0 speakers 全空/全零）→ 用 Stage 3 识别人；
  // 逐字稿匿名标签（说话人1-5）无法解析真名时 → 用 Stage 3 LLM 从上下文推断的真名补齐（去重合并）。
  // 过滤：纪要小节标题误判成人名（「关键决策」「问题」「会议图片引用」「决策依据」等）
  const speakerCount = (args.stage0?.speakers ?? []).length;
  for (const p of o?.people ?? []) {
    if (participants.length >= Math.max(speakerCount + 2, 4)) break; // 防幻觉人物刷屏
    // 只补「实际发言」的人（有发言质量或样例引文），被点名未到场的不计
    if (p.speechQuality == null && (p.sampleQuotes?.length ?? 0) === 0) continue;
    const name = canonName(people, s(p.person.name));
    if (!name || seenP.has(name) || (args.stage0 && !hasAttendanceEvidence(args.stage0, name))) continue;
    if (name.length > 12 || SECTION_HINT.test(name) || /[纪要图片引用决策问题依据议程记录总结摘要名单出席参会]/.test(name)) continue;
    seenP.add(name);
    participants.push({ id: people.idOf({ name }) || name, name });
  }
  // 展示排序：真名在前，匿名标签（说话人N）在后
  participants.sort((a, b) => Number(/^说话人\d+$/.test(a.name)) - Number(/^说话人\d+$/.test(b.name)));

  const tension = ok('tension')
    ? o!.tensions.map((t, i) => ({
        id: s(t.localId) || `T${i + 1}`,
        between: uniq(t.between.map(people.idOf)),
        topic: s(t.topic),
        intensity: Math.max(0, Math.min(1, Number(t.intensity) || 0)),
        summary: s(t.summary),
        evidence: (t as any).evidence === 'inferred' ? 'inferred' : 'stated' as 'stated' | 'inferred',
        inferredFrom: s((t as any).inferredFrom) || null,
        ...(t.conflict ? { conflict: t.conflict } : {}),
        ...(t.quotes?.length ? { positions: t.quotes.map(q => ({
          who: people.idOf(q.side), turn: q.turn, quote: q.quote, stance: q.stance, reported: !!q.reported,
        })) } : {}),
        // moments：优先用双侧 quotes（每方一条，名字规范化），退回单 quote 锚点
        moments: (() => {
          const sideName = (ref: any): string => {
            const n = s(ref?.name);
            // 防线：对象被字符串化的「[object Object]」不是人名
            const resolved = n && n !== '[object Object]' ? canonName(people, n) : '';
            return resolved || people.nameOf(ref) || '';
          };
          const list = (t.quotes ?? []).map((q) => `${sideName(q.side)}：${q.reported ? '转述：' : ''}${q.quote}`.replace(/^：/, ''));
          if (list.length > 0) return list;
          return t.quote
            ? [`${canonName(people, speakerOfQuote(args.stage0 ?? null, t.anchorTurns, t.quote))}：${t.quote}`.replace(/^：/, '')]
            : [];
        })(),
      }))
    : base?.tension ?? [];

  let ci = 0;
  let di = 0;
  const consensus = ok('tension')
    ? o!.consensus.map((c) => ({
        id: c.kind === 'divergence' ? `D${++di}` : `C${++ci}`,
        kind: c.kind,
        text: s(c.text),
        supportedBy: uniq(c.supportedBy.map(people.idOf)),
        sides: c.sides.map((x) => ({ stance: s(x.stance), reason: s(x.reason), by: uniq(x.by.map(people.idOf)) })),
      }))
    : base?.consensus ?? [];

  const STANCE = { support: 'support', oppose: 'against', neutral: 'partial' } as const;
  const crossView = ok('tension')
    ? o!.crossView.map((c, i) => ({
        id: `V${i + 1}`,
        claimBy: people.idOf(c.by),
        claim: s(c.claim),
        responses: c.responses.map((r) => ({ who: people.idOf(r.by), stance: STANCE[r.stance] ?? 'partial', text: s(r.text) })),
      }))
    : base?.crossView ?? [];

  const focusMap = ok('tension')
    ? o!.focusMap.map((f) => ({ who: people.idOf(f.person), themes: f.themes.map(s).filter(Boolean), returnsTo: Number(f.returnsTo) || 0 }))
    : base?.focusMap ?? [];

  const newCognition = ok('people')
    ? o!.newCognition.map((n, i) => ({ id: `N${i + 1}`, who: people.idOf(n.person), before: s(n.before), after: s(n.after), trigger: s(n.trigger), ...(n.evidence ? { evidence: n.evidence } : {}) }))
    : base?.newCognition ?? [];

  const titles = sk.decisions.map((d) => narrativeText(d.title)).filter(Boolean);
  const decision = titles.length > 0
    ? titles.slice(0, 3).join('；')
    : narrativeText(base?.summary?.decision) || '（本次会议未抽取出明确决议）';

  const actionItems = sk.commitments.slice(0, summaryActionLimit).map((c, i) => ({
    id: `A${i + 1}`,
    who: people.idOf(c.owner),
    what: s(c.text),
    due: toDate((c as any).due),
  }));
  const riskTexts = sk.risks.map((r) => s(r.text)).filter(Boolean);

  const themes = new Set<string>();
  for (const f of focusMap) for (const t of f.themes ?? []) themes.add(t);
  const metrics: AnalysisSummaryMetrics = {
    topicsCount: themes.size || tension.length,
    decisionsCount: sk.decisions.length,
    openQuestionsCount: sk.openQuestions.length,
    chronicCount: Number(base?.summary?.metrics?.chronicCount ?? 0) || 0,
    necessityVerdict: (ok('meta') && o!.necessity?.verdict) || base?.summary?.metrics?.necessityVerdict || null,
  };

  return {
    summary: {
      tldr: base?.summary?.tldr ?? null,
      scqa: base?.summary?.scqa ?? null,
      metrics,
      decision,
      actionItems,
      risks: riskTexts.length > 0 ? riskTexts : base?.summary?.risks ?? [],
    },
    tension,
    newCognition,
    focusMap,
    consensus,
    crossView,
    participants,
    _generated: { by: 'staged', runId: args.runId, at: new Date().toISOString(), phase: 2 },
  };
}

// ---------- 叙述调用（tldr / SCQA / 决议叙述）----------

export interface Narrative {
  titlePhrases?: TitlePhrase[];
  tldr: string | null;
  decision: string | null;
  scqa: AnalysisSummaryScqa | null;
}

export function buildNarrativeInput(args: {
  title: string;
  analysis: AnalysisObject;
  skeleton: ResolvedSkeleton;
  people: PersonResolver;
}): Record<string, unknown> {
  const { analysis: a, skeleton: sk, people } = args;
  const names = (ids: string[]) => ids.map((x) => people.nameById(x)).filter(Boolean);
  return {
    title: args.title,
    decisions: sk.decisions.map((d) => ({ title: d.title, rationale: d.rationale ?? null, proposer: people.nameOf(d.proposer) || null })),
    actionItems: a.summary.actionItems.map((x) => ({ who: people.nameById(x.who), what: x.what, due: x.due })),
    assumptions: sk.assumptions.map((x) => ({ text: x.text, evidenceGrade: x.evidenceGrade })),
    openQuestions: sk.openQuestions.map((q) => q.text),
    risks: a.summary.risks,
    tensions: a.tension.map((t) => ({ topic: t.topic, between: names(t.between), intensity: t.intensity, summary: t.summary, evidence: (t as any).evidence ?? 'stated', inferredFrom: (t as any).inferredFrom ?? null })),
    consensus: a.consensus.map((c) => ({ kind: c.kind, text: c.text })),
    newCognition: a.newCognition.map((n) => ({ who: people.nameById(n.who), before: n.before, after: n.after })),
    metrics: a.summary.metrics,
  };
}

export function buildStage5Prompts(input: Record<string, unknown>): { system: string; user: string } {
  const system = [
    '你是会议叙述撰写器。只根据给定的结构化会议结果写叙述，不得引入结构化结果里没有的事实、人名或数字。',
    ...(input.titleEvidence ? ['原标题过于笼统。可选 titlePhrases 数组，从 titleEvidence 的原文中逐字选一至两个最能区别本场的议题短语，每项 {turn,text}。优先主要讨论的问题或待决选择，保留条件和疑问，不把提议写成已定结论。避开人名、机构名和空泛动词。不确定就留空。'] : []),
    '输出一个 JSON 对象，字段：',
    '  "tldr": 不超过 50 字的一句话核心结论；',
    '  "scqa": {"situation": 背景, "complication": 冲突, "question": 核心问题, "answer": 会议给出的回答}，每项 1-3 句；',
    '  "decision": 决议叙述，2-4 段，说明决定了什么、依据是什么、谁负责后续。',
    '没有明确决议时 decision 写清"未形成决议"以及悬而未决的问题。只输出 JSON。',
  ].join('\n');
  const user = `结构化会议结果（${STAGE5_PROMPT_VERSION}）：\n${JSON.stringify(input, null, 2)}`;
  return { system, user };
}

function repairJsonCandidate(raw: string): string {
  let txt = String(raw ?? '').trim();
  const fence = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) txt = fence[1].trim();
  const firstBrace = txt.indexOf('{');
  const lastBrace = txt.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    txt = txt.slice(firstBrace, lastBrace + 1);
  }
  // 把 JSON 字符串字面量内部的裸换行转义成 \n
  let out = '';
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < txt.length; i++) {
    const ch = txt[i];
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && inStr) {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inStr = !inStr;
      out += ch;
      continue;
    }
    if (inStr && (ch === '\n' || ch === '\r')) {
      out += ch === '\n' ? '\\n' : '';
      continue;
    }
    out += ch;
  }
  // 去掉尾部多余逗号
  return out.replace(/,\s*([}\]])/g, '$1');
}

function extractLenientField(raw: string, keys: string[]): string | null {
  for (const k of keys) {
    // 尝试匹配被截断的 JSON 键值："tldr": "..."
    const jsonLike = new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*?)(?:"|$)`, 'i');
    const jm = raw.match(jsonLike);
    if (jm && jm[1]?.trim()) {
      return jm[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').trim();
    }
    // 尝试匹配 Markdown / YAML 键值：tldr: ... 或 **tldr**：...
    const kvLike = new RegExp(`(?:^|\\n)\\s*(?:[-*]\\s*)?(?:\\*\\*)?${k}(?:\\*\\*)?\\s*[:：]\\s*(.+)`, 'i');
    const km = raw.match(kvLike);
    if (km && km[1]?.trim()) {
      return km[1].replace(/^["'`]+|["'`,]+$/g, '').trim();
    }
  }
  return null;
}

export function parseNarrative(raw: string): Narrative | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;

  // 1) 严格 / 修复后 JSON 解析
  const direct = safeJsonParse<any>(text, null);
  const o =
    direct && typeof direct === 'object' && !Array.isArray(direct)
      ? direct
      : safeJsonParse<any>(repairJsonCandidate(text), null);

  if (o && typeof o === 'object' && !Array.isArray(o)) {
    const tldr = narrativeText(o.tldr).slice(0, 120) || null;
    const decision = narrativeText(o.decision) || null;
    const q = o.scqa;
    const scqa =
      q &&
      typeof q === 'object' &&
      ['situation', 'complication', 'question', 'answer'].every((k) => narrativeText(q[k]))
        ? {
            situation: narrativeText(q.situation),
            complication: narrativeText(q.complication),
            question: narrativeText(q.question),
            answer: narrativeText(q.answer),
          }
        : null;
    if (!tldr && !decision && !scqa) return null;
    const titlePhrases = Array.isArray(o.titlePhrases) ? o.titlePhrases.filter((p: any) =>
      p && typeof p.text === 'string' && Number.isInteger(p.turn)).slice(0, 4) : undefined;
    return { tldr, decision, scqa, ...(titlePhrases ? { titlePhrases } : {}) };
  }

  // 2) 宽松键值兜底解析（处理截断 JSON 或 YAML/Markdown 键值形态，纯无结构文本仍返回 null 交由模板降级）
  const tldr = narrativeText(extractLenientField(text, ['tldr'])).slice(0, 120) || null;
  const decision = narrativeText(extractLenientField(text, ['decision'])) || null;
  const situation = narrativeText(extractLenientField(text, ['situation']));
  const complication = narrativeText(extractLenientField(text, ['complication']));
  const question = narrativeText(extractLenientField(text, ['question']));
  const answer = narrativeText(extractLenientField(text, ['answer']));
  const scqa =
    situation && complication && question && answer
      ? { situation, complication, question, answer }
      : null;

  if (!tldr && !decision && !scqa) return null;
  return { tldr, decision, scqa };
}

/** 确定性模板叙述兜底（ADR-006 P1.6：当 LLM 叙述输出畸形/不可解析时零报错退回模板） */
export function buildTemplateNarrative(args: {
  title: string;
  analysis: AnalysisObject;
  skeleton: ResolvedSkeleton;
  people: PersonResolver;
}): Narrative {
  const { title, analysis, skeleton: sk, people } = args;
  const decisionTitles = sk.decisions.map((d) => narrativeText(d.title)).filter(Boolean);
  const riskTexts = analysis.summary.risks.filter(Boolean);
  const questionTexts = sk.openQuestions.map((q) => s(q.text)).filter(Boolean);
  const tensionTopics = analysis.tension.map((t) => s(t.topic)).filter(Boolean);

  const tldrBase =
    decisionTitles.length > 0
      ? `${title || '本场会议'}形成 ${decisionTitles.length} 项决议：${decisionTitles[0]}`
      : questionTexts.length > 0
        ? `${title || '本场会议'}未形成明确决议，核心待决：${questionTexts[0]}`
        : `${title || '本场会议'}已整理结构化议题与行动项`;

  const decisionLines: string[] = [];
  if (decisionTitles.length > 0) {
    decisionLines.push(
      `本场会议共形成 ${decisionTitles.length} 项明确决议：${decisionTitles.join('；')}。`,
    );
  } else {
    decisionLines.push(
      questionTexts.length > 0
        ? `本场会议未形成明确决议，当前悬而未决问题包括：${questionTexts.slice(0, 3).join('；')}。`
        : '本场会议未形成明确决议。',
    );
  }
  if (analysis.summary.actionItems.length > 0) {
    const owners = uniq(
      analysis.summary.actionItems.map((a) => people.nameById(a.who) || a.who).filter(Boolean),
    );
    decisionLines.push(
      `后续拆解出 ${analysis.summary.actionItems.length} 项行动承诺${owners.length > 0 ? `（涉及 ${owners.slice(0, 4).join('、')}）` : ''}。`,
    );
  }

  const scqa: AnalysisSummaryScqa = {
    situation: `围绕「${title || '本次议题'}」展开讨论，共沉淀 ${sk.decisions.length} 项决议与 ${sk.commitments.length} 项行动承诺。`,
    complication:
      tensionTopics.length > 0
        ? `讨论中的主要张力集中在：${tensionTopics.slice(0, 2).join('、')}。`
        : riskTexts.length > 0
          ? `当前识别出的核心风险为：${riskTexts[0]}。`
          : '各方围绕执行路径与关键前提存在待对齐点。',
    question:
      questionTexts.length > 0
        ? questionTexts[0]
        : '如何在控制风险的前提下推进下一阶段落地？',
    answer:
      decisionTitles.length > 0
        ? `会议达成决议：${decisionTitles.slice(0, 2).join('；')}。`
        : '暂未形成最终拍板，需先完成待办验证后再议。',
  };

  return {
    tldr: tldrBase.slice(0, 120),
    decision: decisionLines.join('\n\n'),
    scqa,
  };
}

export function applyNarrative(a: AnalysisObject, n: Narrative | null): AnalysisObject {
  if (!n) return a;
  return {
    ...a,
    summary: {
      ...a.summary,
      tldr: n.tldr ?? a.summary.tldr ?? null,
      scqa: n.scqa ?? a.summary.scqa ?? null,
      decision: n.decision ?? a.summary.decision,
    },
  };
}

// ---------- wiki 主体页（文件名 = entity_id）----------

export interface EntityPage {
  entityId: string;
  name: string;
  aliases: string[];
  entityType: string | null;
  /** 'entity' | 'concept' + 子目录 */
  kind: 'entity' | 'concept';
  subtype: string;
  relPath: string;
  /** 本场提及处（D1 / R1 / fact#1 …），sourceEntry 的"Wiki 实体引用"用 */
  mentions: string[];
  blockContent: string;
}

function wikiPlace(entityType: string | null | undefined): { kind: 'entity' | 'concept'; subtype: string } {
  switch (String(entityType ?? '').toLowerCase()) {
    case 'product': return { kind: 'entity', subtype: 'product' };
    case 'project': return { kind: 'entity', subtype: 'project' };
    case 'technology': return { kind: 'concept', subtype: 'technology' };
    case 'person': return { kind: 'entity', subtype: 'person' };
    case 'event': return { kind: 'entity', subtype: 'event' };
    case 'location': return { kind: 'entity', subtype: 'location' };
    default: return { kind: 'entity', subtype: 'org' }; // company / organization / brand
  }
}

/** 骨架 localId → 展示编号 + 文本（D01 → D1） */
function nodeLabel(sk: ResolvedSkeleton, localId: string): { label: string; kind: string; text: string } | null {
  const lists: Array<[string, string, Array<{ localId: string }>, (x: any) => string]> = [
    ['D', '决策', sk.decisions, (x) => x.title],
    ['C', '承诺', sk.commitments, (x) => x.text],
    ['A', '假设', sk.assumptions, (x) => x.text],
    ['Q', '问题', sk.openQuestions, (x) => x.text],
    ['R', '风险', sk.risks, (x) => x.text],
    ['K', '观点', sk.claims, (x) => x.text],
  ];
  for (const [p, kind, list, text] of lists) {
    const i = list.findIndex((x) => x.localId === localId);
    if (i >= 0) return { label: `${p}${i + 1}`, kind, text: s(text(list[i])) };
  }
  return null;
}

export function planEntityPages(args: {
  meetingId: string;
  title: string;
  date: string | null;
  skeleton: ResolvedSkeleton;
  stage3: Stage3Output | null;
  stage0: Pick<Stage0Result, 'entities' | 'refMap'>;
  people: PersonResolver;
}): EntityPage[] {
  const { skeleton: sk, stage0 } = args;
  const byId = new Map(stage0.entities.map((e) => [e.id, e]));
  const entityOf = (refId: string | null | undefined): string | null =>
    (refId && stage0.refMap.entities[String(refId).toUpperCase()]) || null;
  const acc = new Map<string, { nodes: Map<string, string>; facts: string[]; mentions: string[] }>();
  const slot = (id: string) => {
    let x = acc.get(id);
    if (!x) acc.set(id, (x = { nodes: new Map(), facts: [], mentions: [] }));
    return x;
  };
  const addNode = (entityId: string | null, localId: string) => {
    if (!entityId || !byId.has(entityId)) return;
    const n = nodeLabel(sk, localId);
    if (!n) return;
    const x = slot(entityId);
    if (!x.nodes.has(n.label)) {
      x.nodes.set(n.label, `- ${n.kind} ${n.label} · ${n.text}`);
      x.mentions.push(n.label);
    }
  };
  for (const r of sk.relations) if (r.rel === 'about') addNode(entityOf(r.dst), r.src);
  for (const r of sk.risks) for (const a of r.about ?? []) addNode(a.entityId ?? entityOf(a.refId), r.localId);
  (args.stage3?.facts ?? []).forEach((f, i) => {
    const objName = typeof f.object === 'string' ? f.object : s((f.object as S3Ref)?.name);
    const line = `- ${s(f.subject?.name)} · ${s(f.predicate)} · ${objName}` + (f.quote ? `（「${f.quote}」）` : '');
    const targets = uniq([entityOf(f.subject?.refId), typeof f.object === 'string' ? null : entityOf((f.object as S3Ref)?.refId)].filter(Boolean) as string[]);
    for (const id of targets) {
      if (!byId.has(id)) continue;
      const x = slot(id);
      x.facts.push(line);
      x.mentions.push(`fact#${i + 1}`);
    }
  });

  const pages: EntityPage[] = [];
  for (const [entityId, x] of acc) {
    const e = byId.get(entityId)!;
    const place = wikiPlace(e.type);
    const lines = [`**${args.title || '会议'}**${args.date ? `（${args.date}）` : ''}`, ''];
    if (x.nodes.size > 0) lines.push('本场相关：', ...x.nodes.values(), '');
    if (x.facts.length > 0) lines.push('事实：', ...x.facts, '');
    pages.push({
      entityId,
      name: e.name,
      aliases: e.aliases ?? [],
      entityType: e.type ?? null,
      kind: place.kind,
      subtype: place.subtype,
      relPath: `${place.kind === 'entity' ? 'entities' : 'concepts'}/${place.subtype}/${entityId}.md`,
      mentions: x.mentions,
      blockContent: lines.join('\n').trim(),
    });
  }
  return pages;
}

export async function writeEntityPages(
  root: string,
  meetingId: string,
  pages: EntityPage[],
  now: string = new Date().toISOString(),
): Promise<{ created: number; updated: number; errors: string[] }> {
  let created = 0;
  let updated = 0;
  const errors: string[] = [];
  const blockId = `meeting-${meetingId.slice(0, 8)}`;
  for (const p of pages) {
    if (!/^[0-9a-zA-Z-]+$/.test(p.entityId)) { errors.push(`非法 entity_id: ${p.entityId}`); continue; }
    const file = join(root, p.relPath);
    const blockMeta = { id: blockId, app: 'meeting-notes', via: GEN, meetingId, addedAt: now } as WikiBlockMeta;
    const blockBody = `## ${GEN} · meeting ${meetingId} · ${now.slice(0, 10)}\n\n${p.blockContent}`;
    try {
      if (!existsSync(file)) {
        const fm: WikiFrontmatter = {
          type: p.kind,
          subtype: p.subtype,
          canonical_name: p.name,
          aliases: p.aliases,
          entity_id: p.entityId,
          entity_type: p.entityType ?? undefined,
          slug: p.entityId,
          app: 'meeting-notes',
          generatedBy: GEN as WikiFrontmatter['generatedBy'],
          firstCreatedBy: GEN,
          firstCreatedAt: now,
          lastEditedBy: GEN,
          lastEditedAt: now,
          blocks: [blockMeta],
        };
        await writeFileAtomic(file, `${renderFrontmatter(fm)}\n\n# ${p.name}\n\n${wrapBlock(blockId, blockBody)}\n`);
        created += 1;
      } else {
        const cur = await readFile(file, 'utf8');
        const { frontmatter, body } = parseFrontmatter(cur);
        const blocks = ((frontmatter.blocks ?? []) as WikiBlockMeta[]).filter((b) => b?.id !== blockId);
        blocks.push(blockMeta);
        const fm: WikiFrontmatter = { ...frontmatter, blocks, lastEditedBy: GEN, lastEditedAt: now };
        await writeFileAtomic(file, `${renderFrontmatter(fm)}\n\n${upsertBlock(body, blockId, blockBody).trimStart()}`);
        updated += 1;
      }
    } catch (e) {
      errors.push(`${p.relPath}: ${(e as Error).message}`);
    }
  }
  return { created, updated, errors };
}

// ---------- sourceEntry（9 段）----------

const NONE = '（本场无）';
const link = (n: string) => (n ? `[[${n}]]` : '');

export function renderSourceEntry(args: {
  meetingId: string;
  title: string;
  date: string | null;
  analysis: AnalysisObject;
  skeleton: ResolvedSkeleton;
  stage3: Stage3Output | null;
  stage0: Pick<Stage0Result, 'speakers' | 'people'>;
  people: PersonResolver;
  entityPages: EntityPage[];
  now?: string;
}): string {
  const { analysis: a, skeleton: sk, people } = args;
  const o = args.stage3;
  const now = args.now ?? new Date().toISOString();
  const nm = (id: string) => people.nameById(id);
  const label = (localId: string) => nodeLabel(sk, localId);

  const speakers = args.stage0.speakers.filter((x) => x.personId || x.speakingPct > 0);
  const participants = uniq(speakers.map((x) => (x.personId ? people.nameById(x.personId) : s(x.label))));

  const fm = renderFrontmatter({
    type: 'source',
    subtype: 'meeting',
    meetingId: args.meetingId,
    date: args.date ?? undefined,
    title: args.title,
    participants,
    app: 'meeting-notes',
    generatedBy: GEN as WikiFrontmatter['generatedBy'],
    lastEditedAt: now,
  });

  const out: string[] = [fm, '', `# ${args.title || '会议'}`, ''];
  if (a.summary.tldr) out.push(`> ${a.summary.tldr}`, '');

  // 一、决议
  out.push('## 一、决议', '', a.summary.decision || NONE, '');
  if (a.summary.scqa) {
    const q = a.summary.scqa;
    out.push(`- **S** ${q.situation}`, `- **C** ${q.complication}`, `- **Q** ${q.question}`, `- **A** ${q.answer}`, '');
  }

  // 二、张力
  out.push('## 二、主要张力 · Tensions', '');
  if (a.tension.length === 0) out.push(NONE, '');
  for (const t of a.tension) {
    const latent = (t as any).evidence === 'inferred';
    const latentFrom = s((t as any).inferredFrom);
    out.push(`### ${t.id} · ${t.topic}${latent ? ' · 推断' : ''}`, '', `- 当事人：${t.between.map((x) => link(nm(x))).join(' / ') || '—'} · 强度 ${t.intensity.toFixed(2)}${latent ? ' · 未言明的分歧' : ''}`);
    if (latent && latentFrom) out.push(`- 推断依据：${latentFrom}`);
    if (t.summary) out.push('', t.summary);
    for (const m of t.moments) out.push(`- ${m}`);
    out.push('');
  }

  // 三、共识
  out.push('## 三、共识 · Consensus', '');
  if (a.consensus.length === 0) out.push(NONE);
  for (const c of a.consensus) {
    if (c.kind === 'consensus') {
      const by = c.supportedBy.map((x) => link(nm(x))).join(' / ');
      out.push(`- ${c.id} · ${c.text}` + (by ? ` · 支持: ${by}` : ''));
    } else {
      out.push(`- ${c.id} · （分歧）${c.text}`);
      for (const sd of c.sides) out.push(`  - ${sd.stance}${sd.reason ? `：${sd.reason}` : ''}` + (sd.by.length ? ` — ${sd.by.map((x) => link(nm(x))).join(' / ')}` : ''));
    }
  }
  out.push('');

  // 四、决策链
  out.push('## 四、决策链 · Decision Chain', '');
  if (sk.decisions.length === 0) out.push(NONE, '');
  sk.decisions.forEach((d, i) => {
    const basedOn = sk.relations.filter((r) => r.dst === d.localId && (r.rel === 'underpins')).map((r) => label(r.src)).filter(Boolean);
    const carried = sk.relations.filter((r) => r.dst === d.localId && r.rel === 'implements').map((r) => label(r.src)).filter(Boolean);
    out.push(`### D${i + 1} · ${s(d.title)}`, '');
    const proposer = people.nameOf(d.proposer);
    out.push(`- 提出：${proposer ? link(proposer) : '—'}`);
    out.push(`- 基于：${basedOn.length ? basedOn.map((x) => `${x!.label} · ${x!.text}`).join('；') : '—'}`);
    out.push(`- 承接：${carried.length ? carried.map((x) => `${x!.label} · ${x!.text}`).join('；') : '—'}`);
    if (d.rationale) out.push(`- 理由：${s(d.rationale)}`);
    out.push('');
  });

  // 五、关键判断
  out.push('## 五、关键判断 · Reusable Judgments', '');
  const judgments = o?.judgments ?? [];
  if (judgments.length === 0) out.push(NONE);
  for (const j of judgments) out.push(`- ${j.text} (通用度 ${Number(j.generality).toFixed(2)})` + (j.domain ? ` · ${j.domain}` : ''));
  out.push('');

  // 六、假设 + 待决问题
  out.push('## 六、假设 + 待决问题', '', '**假设**:');
  if (sk.assumptions.length === 0) out.push(NONE);
  sk.assumptions.forEach((x, i) => out.push(`- A${i + 1} · ${s(x.text)} · 证据等级 ${x.evidenceGrade}`));
  out.push('', '**待决**:');
  if (sk.openQuestions.length === 0) out.push(NONE);
  sk.openQuestions.forEach((q, i) => {
    const owner = people.nameOf(q.owner);
    out.push(`- Q${i + 1} · ${s(q.text)} · 类别: ${q.category}` + (owner ? ` · 负责人: ${link(owner)}` : ''));
  });
  out.push('');

  // 七、心智模型
  out.push('## 七、心智模型 · Mental Models', '');
  const models = o?.mentalModels ?? [];
  if (models.length === 0) out.push(NONE);
  for (const m of models) {
    const by = people.nameOf(m.invokedBy);
    out.push(`- ${link(s(m.name))}` + (by ? ` · invoked by ${link(by)}` : '') + ` · 正确使用: ${m.correctly === true ? '✓' : m.correctly === false ? '✗' : '?'}`);
  }
  out.push('');

  // 八、认知偏误
  out.push('## 八、认知偏误 · Cognitive Biases', '');
  const biases = o?.biases ?? [];
  if (biases.length === 0) out.push(NONE);
  for (const b of biases) {
    const by = people.nameOf(b.by);
    out.push(`- ${link(s(b.type))} · severity: ${b.severity}` + (b.quote ? ` · 处: 「${b.quote}」` : '') + (by ? ` · by ${link(by)}` : ''));
  }
  out.push('');

  // 九、反事实
  out.push('## 九、反事实 · Counterfactuals', '');
  const cfs = o?.counterfactuals ?? [];
  if (cfs.length === 0) out.push(NONE);
  for (const c of cfs) {
    const by = people.nameOf(c.rejectedBy);
    out.push(`- 拒绝: ${s(c.path)}` + (c.trackingNote ? ` · 跟踪: ${s(c.trackingNote)}` : '') +
      (c.validityCheckAt ? ` · 复查: ${c.validityCheckAt}` : '') + (by ? ` · by ${link(by)}` : ''));
  }
  out.push('');

  // 引用关键人物
  out.push('## 引用关键人物', '');
  if (speakers.length === 0) out.push(NONE);
  for (const sp of speakers) {
    const n = sp.personId ? people.nameById(sp.personId) : s(sp.label);
    out.push(`- ${link(n)} · 发言 ${Math.round(sp.speakingPct)}%`);
  }
  out.push('');

  // Wiki 实体引用（按 entity_id 链接）
  out.push('## Wiki 实体引用', '');
  if (args.entityPages.length === 0) out.push(NONE);
  for (const p of args.entityPages) out.push(`- [[${p.entityId}|${p.name}]] · 提及于 ${p.mentions.join(', ')}`);
  out.push('');

  return out.join('\n');
}

// ---------- 编排 ----------

export interface Stage5Input {
  source?: string;
  workspaceId?: string | null;
  meetingId: string;
  runId: string | null;
  title: string;
  stage0: Stage0Result;
  resolved: Pick<ResolveResult, 'skeleton'>;
  stage3: Pick<Stage3Result, 'output' | 'stats'> | null;
  roster?: Pick<RosterLike, 'resolve' | 'match'> | null;
  /** 显式传入才写 wiki（runEngine 按 workspace 解析；测试传临时目录） */
  expectedPage?: { sourceHash: string; version: string };
  assetMetadata?: Record<string, unknown>;
  wikiRoot?: string | null;
}

export interface Stage5Result {
  promptVersion: string;
  analysis: AnalysisObject;
  sourceEntry: string | null;
  entityPages: EntityPage[];
  errors: string[];
  stats: {
    analysis: 'written' | 'skipped-manual' | 'superseded' | 'cancelled' | 'failed';
    title?: TitleStatus;
    titleRepair?: TitleRepairState;
    narrative: 'ok' | 'fallback' | 'unparsable' | 'failed' | 'disabled' | 'skipped';
    llmCalls: number;
    sourceWritten: boolean;
    entityPages: { created: number; updated: number } | null;
    durationMs: number;
  };
}

export async function runStage5(deps: Pick<MeetingNotesDeps, 'db' | 'llm'>, input: Stage5Input): Promise<Stage5Result> {
  const t0 = Date.now();
  const errors: string[] = [];
  const sk = input.resolved.skeleton;
  const people = makePersonResolver(input.stage0, input.roster ?? null);

  let base: AnalysisObject | null = null;
  try {
    base = await composeAnalysisFromAxes(deps.db, input.meetingId, input.runId ?? undefined);
  } catch (e) {
    errors.push(`composeAnalysis: ${(e as Error).message}`);
  }
  let analysis = renderStagedAnalysis({
    base,
    skeleton: sk,
    stage3: input.stage3?.output ?? null,
    okBranches: (input.stage3?.stats?.okBranches ?? []) as Stage3Branch[],
    people,
    stage0: input.stage0,
    runId: input.runId ?? undefined,
  });

  const needsTitle = needsTopicTitle(input.title, titleNames(input.stage0));
  let titleStatus: TitleStatus = titleProtected(input.assetMetadata) ? 'protected' : needsTitle ? 'needs_evidence' : 'specific';
  const titleNodes = [...sk.decisions.map(d => ({ ...d, label: d.title })), ...sk.openQuestions.map(q => ({ ...q, label: q.text })),
    ...sk.commitments.map(c => ({ ...c, label: c.text })), ...sk.claims.map(c => ({ ...c, label: c.text }))];
  const titleTurns = new Set(titleNodes.flatMap(n => n.anchorTurns));
  const titleEvidence = titleStatus === 'needs_evidence' ? stagedTitleEvidence(input.stage0, titleTurns) : [];
  let titlePhrases: TitlePhrase[] = [];
  let titleRepair: TitleRepairState = 'not_needed';

  // 叙述：1 次小调用
  let narrative: Stage5Result['stats']['narrative'] = 'skipped';
  let llmCalls = 0;
  const hasContent = sk.decisions.length + sk.commitments.length + sk.openQuestions.length + sk.risks.length +
    analysis.tension.length + analysis.consensus.length > 0;
  const narrativeEnabled = process.env.MN_STAGED_STAGE5_NARRATIVE !== '0';
  if (!narrativeEnabled) {
    narrative = 'disabled';
  } else if (hasContent) {
    const narrativeInput = buildNarrativeInput({ title: input.title, analysis, skeleton: sk, people });
    if (titleEvidence.length) narrativeInput.titleEvidence = titleEvidence;
    const { system, user } = buildStage5Prompts(narrativeInput);
    llmCalls += 1;
    try {
      const raw = await deps.llm.completeWithSystem(system, user, { temperature: 0.3, maxTokens: 1500, responseFormat: 'json' });
      const n = parseNarrative(raw);
      if (n) {
        titlePhrases = n.titlePhrases ?? [];
        analysis = applyNarrative(analysis, n);
        narrative = 'ok';
      } else {
        // ADR-006 P1.6：不可解析时确定性降级为模板叙述，保证 tldr/scqa/decision 完整可用且不报错
        analysis = applyNarrative(
          analysis,
          buildTemplateNarrative({ title: input.title, analysis, skeleton: sk, people }),
        );
        narrative = 'fallback';
      }
    } catch (e) {
      narrative = 'failed';
      errors.push(`narrative: ${(e as Error).message}`);
    }
  }

  // Keep human identities when regenerating the displayed roster, including quiet participants.
  const confirmed = await readConfirmedMeetingPeople(deps.db, input.meetingId);
  if (confirmed.length) {
    const people = [...(analysis.participants ?? [])];
    for (const binding of confirmed) {
      const matches = people.filter(p => p.id === binding.id || p.name === binding.raw_label || p.name === binding.name);
      const person = { ...matches[0], id: binding.id, name: binding.name, ...(binding.role ? { role: binding.role } : {}) };
      if (!matches.length) {
        if(!input.source || !input.workspaceId || input.stage0.speakers.some(s=>s.personId===binding.id&&s.chars>0)) people.push(person);
      }
      else {
        people[people.indexOf(matches[0])] = person;
        for (const duplicate of matches.slice(1)) people.splice(people.indexOf(duplicate), 1);
      }
    }
    analysis.participants = people;
  }
  // 仍是「说话人N」的条目：沿用本场或同稿会议已有的角色标签（已确认到人的条目在上面处理过，这里不碰）。
  // 分层模式的说话人没有模型给的 role，所以这里只会复用已有标签，不会凭空起名。
  let knownLabels: KnownParticipantLabel[] = [];
  try {
    knownLabels = await loadKnownParticipantLabels(deps.db, input.meetingId);
  } catch (e) {
    logger.warn('[stage5] loadKnownParticipantLabels failed, 占位说话人保持原样:', (e as Error).message);
  }
  analysis.participants = applyParticipantFallback(analysis.participants ?? [], knownLabels).participants;
  if(input.source && input.workspaceId){
    const rejected=await deps.db.query(`SELECT mp.raw_label FROM mn_meeting_participants mp JOIN assets a ON a.id=mp.meeting_id
      WHERE a.workspace_id=$1 AND a.id=$2 AND mp.status='rejected'`,[input.workspaceId,input.meetingId]);
    const previous = reviewedNames(input.assetMetadata,input.expectedPage?.sourceHash);
    const plan=promote({meetingId:input.meetingId,source:input.source,previous,protected:true,confirmed,speakers:input.stage0.speakers,
      rejected:rejected.rows.map(r=>r.raw_label),generated:analysis.participants,
      proposals:(input.stage3?.output?.people??[]).map(p=>s(p.person.name))});
    analysis.participants=plan.people;
    Object.assign(analysis,{attendanceReceipts:plan.receipts,attendanceSourceHash:input.expectedPage?.sourceHash});
  }
  const analysisStatus = await persistAnalysisToAsset(deps.db, input.meetingId, analysis, input.expectedPage ? {...input.expectedPage,workspaceId:input.workspaceId}:undefined);

  if (analysisStatus === 'written' && titleStatus === 'needs_evidence' && input.expectedPage && input.runId) {
    const fallback = titleNodes.flatMap(n => n.anchorTurns.map(turn => ({ turn, text: n.label })));
    let candidate = groundedTitle(titlePhrases, input.stage0, titleTurns) ?? groundedTitle(fallback, input.stage0, titleTurns);
    if (!candidate) {
      if (!narrativeEnabled) titleRepair = 'disabled';
      else {
        const repair = await repairStagedTitle(deps.llm, input.stage0, titleEvidence);
        candidate = repair.candidate;
        titleRepair = repair.state;
        llmCalls += repair.calls;
        if (!candidate) errors.push(repair.state === 'failed' ? 'title: 专项起题调用失败' : 'title: 专项补救后仍需核对原文');
      }
    }
    if (candidate) {
      try {
        titleStatus = await saveStagedTitle(deps.db, { meetingId: input.meetingId, runId: input.runId, oldTitle: input.title,
          meta: input.assetMetadata, sourceHash: input.expectedPage.sourceHash, ...candidate });
      } catch { errors.push('title: 展示标题未写入'); }
    }
  }

  // wiki：sourceEntry + 主体页
  let sourceEntry: string | null = null;
  let sourceWritten = false;
  let entityStats: { created: number; updated: number } | null = null;
  let entityPages: EntityPage[] = [];
  if (analysisStatus === 'written' && input.wikiRoot) {
    let date: string | null = null;
    try {
      const r = await deps.db.query(`SELECT meeting_date FROM v_mn_meeting WHERE id = $1::text`, [input.meetingId]);
      const d = r.rows?.[0]?.meeting_date;
      date = d ? (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)) : null;
    } catch (e) {
      errors.push(`meeting_date: ${(e as Error).message}`);
    }
    entityPages = planEntityPages({ meetingId: input.meetingId, title: input.title, date, skeleton: sk, stage3: input.stage3?.output ?? null, stage0: input.stage0, people });
    sourceEntry = renderSourceEntry({
      meetingId: input.meetingId, title: input.title, date, analysis, skeleton: sk,
      stage3: input.stage3?.output ?? null, stage0: input.stage0, people, entityPages,
    });
    try {
      const w = await withWikiGeneratedBy(GEN, () =>
        persistClaudeWiki(deps as MeetingNotesDeps, input.meetingId, { sourceEntry: sourceEntry! }, input.wikiRoot!, input.title || null));
      sourceWritten = w.sourceWritten;
    } catch (e) {
      errors.push(`sourceEntry: ${(e as Error).message}`);
    }
    const ep = await writeEntityPages(input.wikiRoot, input.meetingId, entityPages);
    entityStats = { created: ep.created, updated: ep.updated };
    errors.push(...ep.errors);
  }

  return {
    promptVersion: STAGE5_PROMPT_VERSION,
    analysis,
    sourceEntry,
    entityPages,
    errors,
    stats: {
      analysis: analysisStatus,
      title: titleStatus,
      titleRepair,
      narrative,
      llmCalls,
      sourceWritten,
      entityPages: entityStats,
      durationMs: Date.now() - t0,
    },
  };
}
