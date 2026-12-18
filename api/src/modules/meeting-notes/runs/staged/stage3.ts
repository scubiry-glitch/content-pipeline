// runs/staged/stage3.ts — Stage 3 解读层（ADR-005 §6 Stage 3 / G4.1）
//
// - 四路并行：people / knowledge / tension / meta 各 1 次调用（MN_STAGED_STAGE3_BRANCHES=2 合并为 2 路），
//   system 相同、user 前缀（转写 + 注册表 + 骨架）相同，只有「本路任务」不同 → 便于 provider 前缀缓存
// - 每路绑定专家人设（personaByAxis，ROLE_TO_AXES 扩散）+ 装饰器（DECORATOR_FRAGMENTS）
// - 解析 + 校验（与 Stage 4 同口径）：anchor 越界剔除、无有效 anchor 的条目丢弃、引文逐字不符置空、枚举 / 区间规整
// - 产出挂到骨架 ID 上（L1，来源 stage3@v1）：
//     judgment -abstracted_from-> decision；mental_model -supports-> decision / judgment；
//     bias -affects-> decision / assumption；counterfactual -rejected_at-> decision；decision -contested_by-> tension
// - 落库 source='staged'（迁移 044）：判断 / 反事实走 NodeIdentityWriter（重跑沿用 id）；
//   偏误 / 心智模型 / 张力用稳定 uuid（会议 + 类别 + 文本 + 首个 anchor），边在重跑间保持稳定；
//   每场一行的表（决策质量 / 必要性 / 情绪曲线 / 发言质量 …）upsert，不覆盖 human_edit / manual_import。
// - 某一路失败（重试 1 次仍失败）：其它路照常落库；失败路的表不清理；
//   产出边的分路（knowledge / tension）有失败时，边只 upsert、不按来源替换（避免把旧边误撤回）。

import { activitySchema, type FactActivity, factWorkSchema, type FactWork } from './stageFactWork.js';
import { createHash } from 'node:crypto';
import type { MeetingNotesDeps } from '../../types.js';
import { ingestFacts } from '../../../content-library/index.js';
import { safeJsonParse } from '../../axes/_shared.js';
import { NODE_SPECS, NodeIdentityWriter } from '../nodeIdentity.js';
import {
  replaceRelationsForSource,
  upsertRelation,
  type RelationInput,
  type ReplaceResult,
} from '../../relations/relationStore.js';
import { identifiableName } from '../../review/participantLane.js';
import { normalizeName } from '../../parse/nameNormalize.js';
import { sourceLabelIndex } from '../../parse/speakerLabels.js';
import { hasAttendanceEvidence, meetingChannelPerson, type Stage0Result, type Stage0Turn } from './stage0.js';
import { normalizeQuoteText, quoteMatches } from './stage4.js';
import { STAGED_SOURCE, ENTITY_NODE_TYPE, type ResolveResult, type RosterLike } from './stage15.js';
import {
  STAGE3_PROMPT_VERSION,
  buildStage3SystemPrompt,
  buildStage3SharedPrefix,
  buildStage3BranchTask,
  planStage3Groups,
  renderTranscriptForStage3,
  type Stage3Branch,
} from './prompts/interpret.js';

// ---------- 类型 ----------

export interface S3Ref { name: string; refId: string | null }
export type SourceExcerpt = { turn: number; quote: string; reported?: boolean };
export type BeliefEvidence = Record<'before' | 'trigger' | 'after', SourceExcerpt>;
export type AbsenceReview = { finding: 'not_observed' | 'insufficient_source'; turns: number[] };
export type SourceReview = Partial<Record<'tension' | 'belief', AbsenceReview>>;
interface Anchored { anchorTurns: number[]; quote: string | null }

export interface S3Person {
  person: S3Ref;
  role: string | null;
  roleConfidence: number;
  speechQuality: number | null;
  entropyPct: number | null;
  followedUp: number;
  sampleQuotes: Array<{ turn: number; quote: string }>;
  silence: Array<{ topic: string; state: 'spoke' | 'normal_silence' | 'abnormal_silence' | 'absent'; anomalyScore: number }>;
  /** 匿名说话人标签（「说话人1」等）→ 该真名的绑定；仅 LLM 有明确上下文依据时才填 */
  speakerLabels?: string[];
}
export interface S3NewCognition extends Anchored { person: S3Ref | null; before: string; after: string; trigger: string | null; evidence?: BeliefEvidence }
export interface S3Judgment extends Anchored { localId: string; text: string; domain: string | null; generality: number; abstractedFrom: string[] }
export interface S3MentalModel extends Anchored { localId: string; name: string; invokedBy: S3Ref | null; correctly: boolean | null; outcome: string | null; supports: string[] }
export interface S3Bias extends Anchored { localId: string; type: string; by: S3Ref | null; severity: 'low' | 'med' | 'high'; mitigated: boolean; mitigation: string | null; affects: string[] }
export interface S3Counterfactual extends Anchored { localId: string; path: string; rejectedBy: S3Ref | null; trackingNote: string | null; validityCheckAt: string | null; rejectedAt: string[] }
export interface S3Fact extends Anchored { activity?: FactActivity; work?: FactWork; subject: S3Ref; predicate: string; object: S3Ref | string; confidence: number }
export interface S3SideQuote { stance?: string; side: S3Ref; quote: string; turn?: number; reported?: boolean }
export interface S3Tension extends Anchored { localId: string; topic: string; between: S3Ref[]; intensity: number; summary: string | null; contests: string[]; quotes: S3SideQuote[]; evidence?: 'stated' | 'inferred'; inferredFrom?: string | null; conflict?: string }
export interface S3Consensus { kind: 'consensus' | 'divergence'; text: string; supportedBy: S3Ref[]; sides: Array<{ stance: string; reason: string | null; by: S3Ref[] }>; anchorTurns: number[] }
export interface S3CrossView { claim: string; by: S3Ref | null; responses: Array<{ by: S3Ref | null; stance: 'support' | 'oppose' | 'neutral'; text: string }>; anchorTurns: number[] }
export interface S3Focus { person: S3Ref | null; themes: string[]; returnsTo: number }
export interface S3DecisionQuality { overall: number; clarity: number; actionable: number; traceable: number; falsifiable: number; aligned: number; notes: string[] }
export interface S3Necessity { verdict: 'async_ok' | 'partial' | 'needed'; suggestedDurationMin: number | null; reasons: string[] }
export interface S3Emotion { turn: number; valence: number; intensity: number; label: string | null }

export interface Stage3Output {
  people: S3Person[];
  newCognition: S3NewCognition[];
  judgments: S3Judgment[];
  mentalModels: S3MentalModel[];
  biases: S3Bias[];
  counterfactuals: S3Counterfactual[];
  facts: S3Fact[];
  tensions: S3Tension[];
  consensus: S3Consensus[];
  crossView: S3CrossView[];
  focusMap: S3Focus[];
  decisionQuality: S3DecisionQuality | null;
  necessity: S3Necessity | null;
  emotionCurve: S3Emotion[];
}

export function emptyStage3Output(): Stage3Output {
  return {
    people: [], newCognition: [], judgments: [], mentalModels: [], biases: [], counterfactuals: [], facts: [],
    tensions: [], consensus: [], crossView: [], focusMap: [], decisionQuality: null, necessity: null, emotionCurve: [],
  };
}

export interface Stage3ParseContext {
  stage0: Stage0Result;
  /** 骨架 localId → 落库后的节点（Stage 1.5 的 persisted.ids） */
  skeletonIds: Record<string, { type: string; id: string }>;
}

export interface QuoteStats { checked: number; matched: number }

// ---------- 规整工具 ----------

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());
const clamp = (v: unknown, lo: number, hi: number, dflt: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt;
};
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);

function ref(v: unknown): S3Ref | null {
  if (v == null) return null;
  if (typeof v === 'string') return v.trim() ? { name: v.trim(), refId: null } : null;
  if (typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  // LLM 有时把名字放错键（who/by/label/speaker…）或嵌成对象——先取常见键，纯对象直接弃名，防 String(obj) 产出「[object Object]」
  let rawName: unknown = o.name;
  if (rawName == null || typeof rawName !== 'string') {
    const alt = o as Record<string, unknown>;
    rawName = [alt.label, alt.who, alt.by, alt.person, alt.speaker, alt.side]
      .find((x) => typeof x === 'string' && x.trim()) ?? '';
  }
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  const r = typeof o.refId === 'string' ? o.refId.trim().toUpperCase() : '';
  const refId = /^[PE]:\d+$/.test(r) ? r : null;
  if (!name && !refId) return null;
  return { name, refId };
}
const refs = (v: unknown): S3Ref[] => arr(v).map(ref).filter((x): x is S3Ref => !!x);
const ids = (v: unknown): string[] => Array.from(new Set(arr(v).map((x) => str(x).toUpperCase()).filter(Boolean)));

function quotedSpeech(turn: Stage0Turn, quote: string) {
  if (!turn.speechSpans) return turn;
  const text = normalizeQuoteText(turn.text), needle = normalizeQuoteText(quote);
  const first = text.indexOf(needle);
  if (needle.length < 2 || first < 0 || first !== text.lastIndexOf(needle)) return;
  const span = turn.speechSpans.find(s => quoteMatches(quote, [turn.text.slice(s.from, s.to)]));
  if (span) return { speaker: span.speaker, text: turn.text.slice(span.from, span.to) };
}

export function validateSideQuotes(raw: unknown, anchors: number[], stage0: Stage0Result, stats: QuoteStats): S3SideQuote[] {
  const matched: S3SideQuote[] = [];
  const sourceLabel = sourceLabelIndex(stage0.speakers.map(s => s.label));
  for (const item of arr(raw)) {
    const side = ref(item?.side), excerpt = typeof item?.quote === 'string' ? item.quote.trim() : '';
    if (!excerpt) continue;
    stats.checked++;
    if (!side) continue;
    const explicit = Number(item.turn);
    const turns = stage0.turns.filter(t => (t.n === explicit || anchors.includes(t.n)) && quoteMatches(excerpt, [t.text]));
    const located = turns.find(t => t.n === explicit) ?? (turns.length === 1 ? turns[0] : undefined);
    if (!located) continue;
    const speech = quotedSpeech(located, excerpt);
    if (!speech) continue;
    const speaker = stage0.speakers.find(s => s.key === speech.speaker);
    const channel = meetingChannelPerson(stage0.speakers, side.name);
    if (channel !== undefined) side.refId = stage0.people.find(p => p.id === channel)?.ref ?? null;
    const registryId = side.refId ? stage0.refMap.people[side.refId] : undefined;
    const registryPerson = registryId ? stage0.people.find(p => p.id === registryId) : undefined;
    if (registryPerson && side.name && ![registryPerson.name, ...registryPerson.aliases].includes(side.name) &&
        !(speaker && speaker.personId === registryId && speaker.label === side.name)) continue;
    const direct = speaker && (registryId && speaker.personId ? registryId === speaker.personId :
      speaker.label === side.name || speaker.key === side.name || sourceLabel(side.name) === speaker.label);
    let reported = item.reported === true;
    if (!direct || reported) {
      const personName = side.name || stage0.people.find(p => p.id === registryId)?.name;
      if (!personName) continue;
      const marker = new RegExp(personName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*(?:认为|提出|表示|要求|建议|指出|担心|主张|答复|反对|同意|说|[：:])', 'u');
      // The reported statement and the named attribution must occupy the same clause.
      const clause = speech.text.split(/[。！？!?；;\n]/u).find(s => {
        const m = marker.exec(s);
        if (!m) return false;
        const after = s.slice(m.index + m[0].length).split(/[,，](?:但|而|可是|不过|我(?:认为|主张|建议))/u)[0];
        return quoteMatches(excerpt, [after]) || (excerpt.includes(m[0]) && quoteMatches(excerpt, [m[0] + after]));
      });
      if (!clause) continue;
      reported = true;
    }
    stats.matched++;
    const stance = typeof item.stance === 'string' && quoteMatches(item.stance, [excerpt]) ? item.stance.trim() : '';
    matched.push({ ...(stance ? { stance } : {}), side: {...side, name: registryPerson?.name || (speaker?.key === side.name ? speaker.label : side.name) || ''}, quote: excerpt, turn: located.n, reported });
  }
  return matched.filter(q => !matched.some(other =>
    (q.side.refId || q.side.name) !== (other.side.refId || other.side.name) &&
    normalizeQuoteText(q.quote) === normalizeQuoteText(other.quote)));
}

/** Before and after must belong to the same person. The trigger may be another speaker's evidence. */
export function validateBeliefEvidence(raw: any, person: S3Ref, source: Stage0Result, claims?: { before: string; trigger: string; after: string }): BeliefEvidence | undefined {
  if (!raw || !person) return undefined;
  const parts: Partial<BeliefEvidence> = {};
  for (const key of ['before', 'trigger', 'after'] as const) {
    const e = raw[key];
    const turn = source.turns.find(t => t.n === Number(e?.turn));
    if (!turn || typeof e.quote !== 'string' || !quoteMatches(e.quote, [turn.text])) return undefined;
    if (key === 'trigger' && !quotedSpeech(turn, e.quote)) return undefined;
    if (claims && normalizeQuoteText(claims[key]) !== normalizeQuoteText(e.quote)) return undefined;
    const excerpt: SourceExcerpt = { turn: turn.n, quote: e.quote.trim() };
    if (key !== 'trigger') {
      const [matched] = validateSideQuotes([{ ...excerpt, side: person, reported: e.reported }], [turn.n], source, { checked: 0, matched: 0 });
      if (!matched) return undefined;
      if (matched.reported) excerpt.reported = true;
    }
    parts[key] = excerpt;
  }
  const evidence = parts as BeliefEvidence;
  const distinct = new Set(Object.values(evidence).map(e => normalizeQuoteText(e.quote)));
  return distinct.size === 3 && evidence.before.turn <= evidence.after.turn && evidence.trigger.turn <= evidence.after.turn ? evidence : undefined;
}

export function hasTwoPositions(t: S3Tension): boolean {
  const sides = (r: S3Ref) => r.refId || r.name;
  const parties = new Set(t.between.map(sides));
  if (!t.conflict || t.evidence === 'inferred') return false;
  return t.quotes.some((a, i) => a.stance && parties.has(sides(a.side)) && t.quotes.slice(i + 1).some(b =>
    b.stance && parties.has(sides(b.side)) && sides(a.side) !== sides(b.side) &&
    normalizeQuoteText(a.quote) !== normalizeQuoteText(b.quote) && normalizeQuoteText(a.stance!) !== normalizeQuoteText(b.stance)));
}

function makeAnchorTools(stage0: Stage0Result, quotes: QuoteStats) {
  const byN = new Map(stage0.turns.map((t) => [t.n, t.text]));
  const anchors = (v: unknown): number[] => {
    const raw = Array.isArray(v) ? v : v != null ? [v] : [];
    return Array.from(new Set(raw.map((x) => Number(x)).filter((n) => Number.isInteger(n) && byN.has(n))));
  };
  const quote = (q: unknown, turns: number[]): string | null => {
    const s = str(q);
    if (!s) return null;
    quotes.checked += 1;
    if (quoteMatches(s, turns.map((n) => byN.get(n) ?? ''))) {
      quotes.matched += 1;
      return s;
    }
    return null;
  };
  return { anchors, quote, hasTurn: (n: number) => byN.has(n) };
}

/** 本路负责的输出字段 */
const BRANCH_KEYS: Record<Stage3Branch, Array<keyof Stage3Output>> = {
  people: ['people', 'newCognition'],
  knowledge: ['judgments', 'mentalModels', 'biases', 'counterfactuals', 'facts'],
  tension: ['tensions', 'consensus', 'crossView', 'focusMap'],
  meta: ['decisionQuality', 'necessity', 'emotionCurve'],
};

// ---------- 解析 ----------

export interface ParseStage3Result {
  ok: boolean;
  review?: SourceReview;
  rejectedClaims?: { belief: boolean; tension: boolean };
  output: Stage3Output;
  issues: string[];
  quotes: QuoteStats;
  dropped: number;
}

export function parseStage3Output(raw: string, branches: Stage3Branch[], ctx: Stage3ParseContext): ParseStage3Result {
  const out = emptyStage3Output();
  const issues: string[] = [];
  const quotes: QuoteStats = { checked: 0, matched: 0 };
  let dropped = 0;
  const obj = safeJsonParse<any>(raw, null);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, output: out, issues: ['输出不是 JSON 对象'], quotes, dropped };
  }
  const { anchors, quote, hasTurn } = makeAnchorTools(ctx.stage0, quotes);
  const usedIds = new Set<string>();
  const localId = (v: unknown, prefix: string, i: number): string => {
    let id = str(v).toUpperCase();
    if (!id || !id.startsWith(prefix) || usedIds.has(id)) id = `${prefix}${i + 1}`;
    while (usedIds.has(id)) id = `${id}_`;
    usedIds.add(id);
    return id;
  };
  /** 需要证据的条目：无有效 anchor 丢弃 */
  const anchored = (it: any, label: string): Anchored | null => {
    const a = anchors(it?.anchorTurns);
    if (a.length === 0) {
      dropped += 1;
      issues.push(`${label}: 无有效 anchorTurns，丢弃`);
      return null;
    }
    return { anchorTurns: a, quote: quote(it?.quote, a) };
  };
  const want = new Set(branches.flatMap((b) => BRANCH_KEYS[b]));

  if (want.has('people')) {
    for (const it of arr(obj.people)) {
      const person = ref(it?.person ?? it?.who);
      if (!person) { dropped += 1; continue; }
      const sample = arr(it?.sampleQuotes)
        .map((q) => ({ turn: Number(q?.turn), quote: str(q?.quote) }))
        .filter((q) => hasTurn(q.turn) && q.quote)
        .map((q) => ({ turn: q.turn, quote: quote(q.quote, [q.turn]) }))
        .filter((q): q is { turn: number; quote: string } => !!q.quote);
      const SIL = new Set(['spoke', 'normal_silence', 'abnormal_silence', 'absent']);
      out.people.push({
        person,
        role: str(it?.role).slice(0, 60) || null,
        roleConfidence: clamp(it?.roleConfidence, 0, 1, 0.6),
        speechQuality: it?.speechQuality == null ? null : clamp(it.speechQuality, 0, 1, 0),
        entropyPct: it?.entropyPct == null ? null : clamp(it.entropyPct, 0, 100, 0),
        followedUp: Math.max(0, Math.floor(Number(it?.followedUp) || 0)),
        sampleQuotes: sample,
        silence: arr(it?.silence)
          .map((s) => ({ topic: str(s?.topic), state: SIL.has(str(s?.state)) ? str(s.state) : 'abnormal_silence', anomalyScore: clamp(s?.anomalyScore, 0, 1, 0.5) }))
          .filter((s) => s.topic) as S3Person['silence'],
        // 匿名说话人标签绑定：只收「说话人xx」形态，防 LLM 把任意文本当标签
        speakerLabels: arr(it?.speakerLabels).map((x: unknown) => str(x)).filter((x) => /^说话人[0-9A-Za-z]{1,3}$/.test(x)),
      });
    }
  }
  if (want.has('newCognition')) {
    arr(obj.newCognition).forEach((it, i) => {
      const a = anchored(it, `newCognition#${i + 1}`);
      const before = str(it?.before);
      const after = str(it?.after);
      if (!a || !after) return;
      const person = ref(it?.person ?? it?.who), trigger = str(it?.trigger);
      if (!person || !before || !trigger || normalizeQuoteText(before) === normalizeQuoteText(after)) {
        issues.push(`newCognition#${i + 1}: 人物、原判断、触发依据或新判断不完整，未列入信念变化（发言 ${a.anchorTurns.join(',')}）`);
        dropped++;
        return;
      }
      const evidence = validateBeliefEvidence(it.evidence, person, ctx.stage0, { before, after, trigger });
      if (!evidence) issues.push(`newCognition#${i + 1}: 原判断、触发、新判断缺少可核对引文`);
      out.newCognition.push({ ...a, person, before, after, trigger, ...(evidence ? { evidence } : {}) });
    });
  }
  if (want.has('judgments')) {
    arr(obj.judgments).forEach((it, i) => {
      const text = str(it?.text);
      const a = anchored(it, `judgment ${str(it?.localId) || i + 1}`);
      if (!a || !text) return;
      out.judgments.push({ ...a, localId: localId(it?.localId, 'J', i), text, domain: str(it?.domain).slice(0, 80) || null, generality: clamp(it?.generality ?? it?.generalityScore, 0, 1, 0.5), abstractedFrom: ids(it?.abstractedFrom) });
    });
  }
  if (want.has('mentalModels')) {
    arr(obj.mentalModels).forEach((it, i) => {
      const name = str(it?.name);
      const a = anchored(it, `mentalModel ${str(it?.localId) || i + 1}`);
      if (!a || !name) return;
      out.mentalModels.push({ ...a, localId: localId(it?.localId, 'M', i), name: name.slice(0, 120), invokedBy: ref(it?.invokedBy), correctly: typeof it?.correctly === 'boolean' ? it.correctly : null, outcome: str(it?.outcome) || null, supports: ids(it?.supports) });
    });
  }
  if (want.has('biases')) {
    arr(obj.biases).forEach((it, i) => {
      const type = str(it?.type ?? it?.name);
      const a = anchored(it, `bias ${str(it?.localId) || i + 1}`);
      if (!a || !type) return;
      const sev = str(it?.severity).toLowerCase();
      out.biases.push({ ...a, localId: localId(it?.localId, 'B', i), type: type.slice(0, 60), by: ref(it?.by), severity: sev === 'high' || sev === 'critical' ? 'high' : sev === 'low' ? 'low' : 'med', mitigated: it?.mitigated === true, mitigation: str(it?.mitigation) || null, affects: ids(it?.affects) });
    });
  }
  if (want.has('counterfactuals')) {
    arr(obj.counterfactuals).forEach((it, i) => {
      const path = str(it?.path);
      const a = anchored(it, `counterfactual ${str(it?.localId) || i + 1}`);
      if (!a || !path) return;
      const due = str(it?.validityCheckAt);
      out.counterfactuals.push({ ...a, localId: localId(it?.localId, 'F', i), path, rejectedBy: ref(it?.rejectedBy), trackingNote: str(it?.trackingNote) || null, validityCheckAt: /^\d{4}-\d{2}-\d{2}/.test(due) ? due.slice(0, 10) : null, rejectedAt: ids(it?.rejectedAt) });
    });
  }
  if (want.has('facts')) {
    arr(obj.facts).forEach((it, i) => {
      const subject = ref(it?.subject);
      const predicate = str(it?.predicate);
      const objRef = typeof it?.object === 'object' && it?.object ? ref(it.object) : null;
      const objText = objRef ?? str(it?.object);
      const a = anchored(it, `fact#${i + 1}`);
      if (!a || !subject || !predicate || !objText) return;
      const work = factWorkSchema.safeParse(it?.work);
      const activity = activitySchema.safeParse(it?.activity);
      // Invalid supplied IDs must not turn into unlinked evidence when ref()
      // preserves the ordinary factual text. Only target decisions use the object ID.
      const badRef = (it?.subject?.refId != null && !subject.refId)
        || (activity.success && activity.data.targetProject && it?.object?.refId != null && !objRef?.refId);
      const claim = badRef ? {} : work.success && it?.activity == null ? { work: work.data }
        : it?.work == null && activity.success ? { activity: activity.data } : {};
      out.facts.push({ ...a, ...claim, subject, predicate: predicate.slice(0, 200), object: objText, confidence: clamp(it?.confidence, 0, 1, 0.6) });
    });
  }
  if (want.has('tensions')) {
    arr(obj.tensions).forEach((it, i) => {
      const topic = str(it?.topic);
      const a = anchored(it, `tension ${str(it?.localId) || i + 1}`);
      if (!a || !topic) return;
      const attributed = validateSideQuotes(it?.quotes, a.anchorTurns, ctx.stage0, quotes);
      if (new Set(attributed.map(q => q.side.refId || q.side.name)).size < 2) {
        issues.push(`tension#${i + 1}: 双方引文尚未完整归属`);
      }
      out.tensions.push({ ...a, localId: localId(it?.localId, 'T', i), topic, between: refs(it?.between), intensity: clamp(it?.intensity, 0, 1, 0.5), summary: str(it?.summary) || null, contests: ids(it?.contests),
        evidence: str(it?.evidence) === 'inferred' ? 'inferred' : 'stated',
        inferredFrom: str(it?.inferredFrom) || null,
        ...(it?.positionRelation === 'opposed' && str(it?.conflict) ? { conflict: str(it.conflict) } : {}), quotes: attributed });
    });
  }
  if (want.has('consensus')) {
    for (const it of arr(obj.consensus)) {
      const text = str(it?.text);
      if (!text) { dropped += 1; continue; }
      out.consensus.push({
        kind: it?.kind === 'divergence' ? 'divergence' : 'consensus',
        text,
        supportedBy: refs(it?.supportedBy),
        sides: arr(it?.sides).map((s) => ({ stance: str(s?.stance).slice(0, 200), reason: str(s?.reason) || null, by: refs(s?.by) })).filter((s) => s.stance),
        anchorTurns: anchors(it?.anchorTurns),
      });
    }
  }
  if (want.has('crossView')) {
    for (const it of arr(obj.crossView)) {
      const claim = str(it?.claim);
      if (!claim) { dropped += 1; continue; }
      out.crossView.push({
        claim,
        by: ref(it?.by),
        responses: arr(it?.responses).map((r) => {
          const st = str(r?.stance);
          return { by: ref(r?.by), stance: (st === 'support' || st === 'oppose' ? st : 'neutral') as 'support' | 'oppose' | 'neutral', text: str(r?.text) };
        }).filter((r) => r.text),
        anchorTurns: anchors(it?.anchorTurns),
      });
    }
  }
  if (want.has('focusMap')) {
    for (const it of arr(obj.focusMap)) {
      const themes = arr(it?.themes).map(str).filter(Boolean);
      if (themes.length === 0) { dropped += 1; continue; }
      out.focusMap.push({ person: ref(it?.person ?? it?.who), themes, returnsTo: Math.max(0, Math.floor(Number(it?.returnsTo) || 0)) });
    }
  }
  if (want.has('decisionQuality') && obj.decisionQuality && typeof obj.decisionQuality === 'object') {
    const q = obj.decisionQuality;
    out.decisionQuality = {
      overall: clamp(q.overall, 0, 1, 0), clarity: clamp(q.clarity, 0, 1, 0), actionable: clamp(q.actionable, 0, 1, 0),
      traceable: clamp(q.traceable, 0, 1, 0), falsifiable: clamp(q.falsifiable, 0, 1, 0), aligned: clamp(q.aligned, 0, 1, 0),
      notes: arr(q.notes).map(str).filter(Boolean),
    };
  }
  if (want.has('necessity') && obj.necessity && typeof obj.necessity === 'object') {
    const n = obj.necessity;
    const v = str(n.verdict);
    const dur = Number(n.suggestedDurationMin);
    out.necessity = {
      verdict: v === 'async_ok' || v === 'partial' ? v : 'needed',
      suggestedDurationMin: Number.isFinite(dur) && dur > 0 ? Math.floor(dur) : null,
      reasons: arr(n.reasons).map(str).filter(Boolean),
    };
  }
  if (want.has('emotionCurve')) {
    for (const it of arr(obj.emotionCurve)) {
      const turn = Number(it?.turn);
      if (!hasTurn(turn)) { dropped += 1; continue; }
      out.emotionCurve.push({ turn, valence: clamp(it?.valence, -1, 1, 0), intensity: clamp(it?.intensity, 0, 1, 0), label: str(it?.label) || null });
    }
    out.emotionCurve.sort((a, b) => a.turn - b.turn);
  }
  const review: SourceReview = {};
  for (const [branch, key] of [['people', 'belief'], ['tension', 'tension']] as const) {
    if (!branches.includes(branch)) continue;
    const value = obj[`${key}Review`];
    const turns = anchors(value?.turns);
    if (turns.length && ['not_observed', 'insufficient_source'].includes(value?.finding)) {
      review[key] = { finding: value.finding, turns };
    }
  }
  const rejectedClaims = { belief: want.has('newCognition') && arr(obj.newCognition).length > out.newCognition.length,
    tension: want.has('tensions') && arr(obj.tensions).length > out.tensions.length };
  return { ok: true, output: out, issues, quotes, dropped, review, rejectedClaims };
}

// ---------- L1 关系 ----------

export interface Stage3Relation {
  src: string;
  dst: string;
  rel: 'abstracted_from' | 'supports' | 'affects' | 'rejected_at' | 'contested_by';
  anchorTurns: number[];
  quote: string | null;
}

export const STAGE3_NODE_TYPES = {
  J: NODE_SPECS.judgments.nodeType,
  F: NODE_SPECS.counterfactuals.nodeType,
  B: 'mn.bias',
  M: 'mn.mental_model',
  T: 'mn.tension',
} as const;

/** 按 ADR §4.4 的 src → dst 约束生成边；终点不存在或类型不符的丢弃 */
export function buildStage3Relations(
  out: Pick<Stage3Output, 'judgments' | 'mentalModels' | 'biases' | 'counterfactuals' | 'tensions'>,
  skeletonIds: Record<string, { type: string; id: string }>,
): { relations: Stage3Relation[]; dropped: number } {
  const relations: Stage3Relation[] = [];
  let dropped = 0;
  const skType = (id: string) => skeletonIds[id]?.type ?? null;
  const judgments = new Set(out.judgments.map((j) => j.localId));
  const push = (ok: boolean, r: Stage3Relation) => (ok ? relations.push(r) : (dropped += 1));
  for (const j of out.judgments) {
    for (const d of j.abstractedFrom) push(skType(d) === 'mn.decision', { src: j.localId, dst: d, rel: 'abstracted_from', anchorTurns: j.anchorTurns, quote: j.quote });
  }
  for (const m of out.mentalModels) {
    for (const d of m.supports) push(skType(d) === 'mn.decision' || judgments.has(d), { src: m.localId, dst: d, rel: 'supports', anchorTurns: m.anchorTurns, quote: m.quote });
  }
  for (const b of out.biases) {
    for (const d of b.affects) push(skType(d) === 'mn.decision' || skType(d) === 'mn.assumption', { src: b.localId, dst: d, rel: 'affects', anchorTurns: b.anchorTurns, quote: b.quote });
  }
  for (const f of out.counterfactuals) {
    for (const d of f.rejectedAt) push(skType(d) === 'mn.decision', { src: f.localId, dst: d, rel: 'rejected_at', anchorTurns: f.anchorTurns, quote: f.quote });
  }
  for (const t of out.tensions) {
    for (const d of t.contests) push(skType(d) === 'mn.decision', { src: d, dst: t.localId, rel: 'contested_by', anchorTurns: t.anchorTurns, quote: t.quote });
  }
  return { relations, dropped };
}

// ---------- 稳定 id ----------

/** 会议 + 类别 + 文本 + 首个 anchor → 稳定 uuid（v5 格式），重跑时同一条产出得到同一个 id */
export function stableNodeId(meetingId: string, kind: string, text: string, firstAnchor: number | null | undefined): string {
  const norm = normalizeName(String(text ?? '')).toLowerCase().replace(/\s+/g, '');
  const h = createHash('sha1').update(`${meetingId}|${kind}|${norm}|${firstAnchor ?? ''}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${h.slice(18, 20)}-${h.slice(20, 32)}`;
}

// ---------- 落库 ----------

const NOT_HUMAN = (t: string) => `${t}.source NOT IN ('human_edit','manual_import')`;

export interface Stage3PersistResult {
  items: Record<string, number>;
  retracted: number;
  relations: (ReplaceResult & { skipped: boolean; dropped: number }) | null;
  errors: string[];
}

export async function persistStage3(
  deps: Pick<MeetingNotesDeps, 'db'>,
  args: {
    meetingId: string;
    workspaceId: string | null;
    runId: string | null;
    out: Stage3Output;
    okBranches: Set<Stage3Branch>;
    relations: Stage3Relation[];
    skeletonIds: Record<string, { type: string; id: string }>;
    stage0: Stage0Result;
    roster?: Pick<RosterLike, 'resolve' | 'match'> | null;
  },
): Promise<Stage3PersistResult> {
  const { db } = deps;
  const { meetingId, out, okBranches, stage0 } = args;
  const items: Record<string, number> = {
    judgments: 0, counterfactuals: 0, biases: 0, mentalModels: 0, facts: 0, tensions: 0, consensus: 0, focusMap: 0,
    speechQuality: 0, roles: 0, silence: 0, meta: 0, skippedNoPerson: 0,
  };
  const errors: string[] = [];
  let retracted = 0;
  const S = [STAGED_SOURCE];
  const nodeIds = new Map<string, { type: string; id: string }>();
  const meta = (extra: Record<string, unknown>) => JSON.stringify({ stage: STAGE3_PROMPT_VERSION, runId: args.runId, ...extra });
  const exec = async (label: string, sql: string, params: unknown[]) => {
    try {
      return await db.query(sql, params);
    } catch (e) {
      errors.push(`${label}: ${(e as Error).message}`);
      return null;
    }
  };

  // 人物解析：refId → Stage 0 注册表；名字 → 花名册 / 注册表名字
  const nameIdx = new Map<string, string>();
  for (const p of stage0.people) for (const n of [p.name, ...p.aliases]) {
    const k = normalizeName(String(n ?? '')).toLowerCase().replace(/\s+/g, '');
    if (k && !nameIdx.has(k)) nameIdx.set(k, p.id);
  }
  const person = (r: S3Ref | null | undefined): string | null => {
    if (!r) return null;
    const channel = meetingChannelPerson(stage0.speakers, r.name, args.roster);
    if (channel !== undefined) return channel;
    if (r.refId && stage0.refMap.people[r.refId]) return stage0.refMap.people[r.refId];
    if (!r.name) return null;
    return args.roster?.resolve(r.name) ?? nameIdx.get(normalizeName(r.name).toLowerCase().replace(/\s+/g, '')) ?? null;
  };
  const persons = (rs: S3Ref[]) => Array.from(new Set(rs.map(person).filter((x): x is string => !!x)));
  const entity = (r: S3Ref | null): string | null => (r?.refId && stage0.refMap.entities[r.refId]) || null;

  if (okBranches.has('knowledge')) {
    // 判断：NodeIdentityWriter（重跑沿用 id）
    {
      const w = await NodeIdentityWriter.load(db, NODE_SPECS.judgments, meetingId, S);
      for (const j of out.judgments) {
        try {
          const id = await w.write(
            `INSERT INTO mn_judgments
               (text, abstracted_from_meeting_id, author_person_id, domain, generality_score,
                reuse_count, linked_meeting_ids, metadata, source)
             VALUES ($1, $2::uuid, NULL, $3, $4, $5, $6::uuid[], $7::jsonb, $8)`,
            [j.text, meetingId, j.domain, j.generality, 1, [meetingId], meta({ localId: j.localId, quote: j.quote }), STAGED_SOURCE],
            j.text, j.anchorTurns, { assignId: true },
          );
          if (id) nodeIds.set(j.localId, { type: STAGE3_NODE_TYPES.J, id });
          items.judgments += 1;
        } catch (e) {
          errors.push(`judgment: ${(e as Error).message}`);
        }
      }
      retracted += (await w.finish()).length;
    }
    // 反事实
    {
      const w = await NodeIdentityWriter.load(db, NODE_SPECS.counterfactuals, meetingId, S);
      for (const f of out.counterfactuals) {
        try {
          const id = await w.write(
            `INSERT INTO mn_counterfactuals
               (meeting_id, rejected_path, rejected_by_person_id, tracking_note,
                next_validity_check_at, current_validity, source)
             VALUES ($1::uuid, $2, $3::uuid, $4, $5::timestamptz, 'unclear', $6)`,
            [meetingId, f.path, person(f.rejectedBy), f.trackingNote, f.validityCheckAt, STAGED_SOURCE],
            f.path, f.anchorTurns, { assignId: true },
          );
          if (id) nodeIds.set(f.localId, { type: STAGE3_NODE_TYPES.F, id });
          items.counterfactuals += 1;
        } catch (e) {
          errors.push(`counterfactual: ${(e as Error).message}`);
        }
      }
      retracted += (await w.finish()).length;
    }
    // 偏误 / 心智模型：清掉本场 staged 旧行，按稳定 id 重写
    await exec('biases.cleanup', `DELETE FROM mn_cognitive_biases WHERE meeting_id = $1::uuid AND source = $2`, [meetingId, STAGED_SOURCE]);
    const seen = new Set<string>();
    for (const b of out.biases) {
      const id = stableNodeId(meetingId, 'bias', b.type, b.anchorTurns[0]);
      nodeIds.set(b.localId, { type: STAGE3_NODE_TYPES.B, id });
      if (seen.has(id)) continue;
      seen.add(id);
      const r = await exec('bias', `INSERT INTO mn_cognitive_biases
           (id, meeting_id, bias_type, where_excerpt, by_person_id, severity, mitigated, mitigation_strategy, source)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid, $6, $7, $8, $9)`,
        [id, meetingId, b.type, b.quote, person(b.by), b.severity, b.mitigated, b.mitigation, STAGED_SOURCE]);
      if (r) items.biases += 1;
    }
    await exec('mentalModels.cleanup', `DELETE FROM mn_mental_model_invocations WHERE meeting_id = $1::uuid AND source = $2`, [meetingId, STAGED_SOURCE]);
    for (const m of out.mentalModels) {
      const id = stableNodeId(meetingId, 'mental_model', m.name, m.anchorTurns[0]);
      nodeIds.set(m.localId, { type: STAGE3_NODE_TYPES.M, id });
      if (seen.has(id)) continue;
      seen.add(id);
      const r = await exec('mentalModel', `INSERT INTO mn_mental_model_invocations
           (id, meeting_id, model_name, invoked_by_person_id, correctly_used, outcome, expert_source, confidence, source)
         VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6, NULL, $7, $8)`,
        [id, meetingId, m.name, person(m.invokedBy), m.correctly, m.outcome, 0.7, STAGED_SOURCE]);
      if (r) items.mentalModels += 1;
    }
    // facts（SPO）→ 统一经 App 2 ingestFacts 接口落 content_facts（ADR-006 P0.7）
    const factRes = await ingestFacts(
      db,
      args.workspaceId ?? null,
      out.facts.map((f) => {
        const objText = typeof f.object === 'string' ? f.object : f.object.name;
        return {
          id: stableNodeId(meetingId, 'fact', `${f.subject.name}|${f.predicate}|${objText}`, f.anchorTurns[0]),
          subject: f.subject.name || f.subject.refId,
          predicate: f.predicate,
          object: objText,
          confidence: f.confidence,
          anchorTurns: f.anchorTurns,
          quote: f.quote,
          subjectEntityId: entity(f.subject),
          objectEntityId: typeof f.object === 'string' ? null : entity(f.object),
        };
      }),
      {
        assetId: meetingId,
        sourceTag: STAGED_SOURCE,
        replaceSourceTags: [STAGED_SOURCE],
        includeEntityIds: true,
        baseContext: {
          stage: STAGE3_PROMPT_VERSION,
          runId: args.runId,
          meetingId,
        },
      },
    );
    items.facts += factRes.inserted;
    for (const err of factRes.errors) errors.push(err);
  }

  if (okBranches.has('tension')) {
    await exec('tensions.cleanup', `DELETE FROM mn_tensions WHERE meeting_id = $1 AND source = $2`, [meetingId, STAGED_SOURCE]);
    for (const t of out.tensions) {
      const id = stableNodeId(meetingId, 'tension', t.topic, t.anchorTurns[0]);
      const parties = t.between.map(side => ({ name: side.name, personId: person(side) }));
      const betweenIds = [...new Set(parties.map(p => p.personId).filter((id): id is string => !!id))];
      const r = await exec('tension', `INSERT INTO mn_tensions
           (id, meeting_id, tension_key, between_ids, topic, intensity, summary, moments, meta, source)
         VALUES ($1::uuid, $2, $3, $4::uuid[], $5, $6, $7, $8::jsonb, $9::jsonb, $10)
         ON CONFLICT (meeting_id, tension_key) DO UPDATE
           SET between_ids = EXCLUDED.between_ids, topic = EXCLUDED.topic, intensity = EXCLUDED.intensity,
               summary = EXCLUDED.summary, moments = EXCLUDED.moments, meta = EXCLUDED.meta,
               source = EXCLUDED.source, computed_at = NOW()
           WHERE ${NOT_HUMAN('mn_tensions')}
         RETURNING id`,
        [id, meetingId, `S3-${id.slice(0, 8)}`, betweenIds, t.topic, t.intensity, t.summary,
          // moments：优先按 quotes 存 {turn, who, quote}（前端可直接展示「who（#tN）：quote」）；
          // 无 quotes 时退回纯 turn 锚点
          JSON.stringify((t.quotes ?? []).length > 0
            ? t.quotes.map((q) => ({
                turn: q.turn ?? null,
                who: str(q.side?.name) || null,
                quote: q.quote,
                reported: q.reported === true,
                ...(q.stance ? { stance: q.stance } : {}),
              }))
            : t.anchorTurns.map((turn) => ({ turn }))),
          meta({ localId: t.localId, parties, conflict: t.conflict ?? null, evidence: t.evidence ?? 'stated', inferredFrom: t.inferredFrom ?? null, quotes: (t.quotes ?? []).map((q) => ({ by: str(q.side?.name) || null, quote: q.quote, turn: q.turn ?? null, reported: q.reported === true })) }), STAGED_SOURCE]);
      const realId = r?.rows?.[0]?.id ? String(r.rows[0].id) : null;
      if (realId) {
        nodeIds.set(t.localId, { type: STAGE3_NODE_TYPES.T, id: realId });
        items.tensions += 1;
      }
    }
    await exec('consensus.cleanup', `DELETE FROM mn_consensus_items WHERE meeting_id = $1 AND source = $2`, [meetingId, STAGED_SOURCE]);
    for (let i = 0; i < out.consensus.length; i++) {
      const c = out.consensus[i];
      const r = await exec('consensus', `INSERT INTO mn_consensus_items (meeting_id, kind, item_text, supported_by, seq, source)
         VALUES ($1, $2, $3, $4::uuid[], $5, $6) RETURNING id`,
        [meetingId, c.kind, c.text, persons(c.supportedBy), i, STAGED_SOURCE]);
      const itemId = r?.rows?.[0]?.id;
      if (!itemId) continue;
      items.consensus += 1;
      for (let s = 0; s < c.sides.length; s++) {
        await exec('consensus.side', `INSERT INTO mn_consensus_sides (item_id, stance, reason, by_ids, seq, source)
           VALUES ($1::uuid, $2, $3, $4::uuid[], $5, $6)`,
          [itemId, c.sides[s].stance, c.sides[s].reason, persons(c.sides[s].by), s, STAGED_SOURCE]);
      }
    }
    await exec('focusMap.cleanup', `DELETE FROM mn_focus_map WHERE meeting_id = $1 AND source = $2`, [meetingId, STAGED_SOURCE]);
    for (const f of out.focusMap) {
      const pid = person(f.person);
      if (!pid) { items.skippedNoPerson += 1; continue; }
      const r = await exec('focusMap', `INSERT INTO mn_focus_map (meeting_id, person_id, themes, returns_to, source)
         VALUES ($1, $2::uuid, $3::text[], $4, $5)
         ON CONFLICT (meeting_id, person_id) DO UPDATE
           SET themes = EXCLUDED.themes, returns_to = EXCLUDED.returns_to, source = EXCLUDED.source, computed_at = NOW()
           WHERE ${NOT_HUMAN('mn_focus_map')}`,
        [meetingId, pid, f.themes, f.returnsTo, STAGED_SOURCE]);
      if (r) items.focusMap += 1;
    }
  }

  if (okBranches.has('people')) {
    for (const t of ['mn_speech_quality', 'mn_role_trajectory_points', 'mn_silence_signals']) {
      await exec(`${t}.cleanup`, `DELETE FROM ${t} WHERE meeting_id = $1::uuid AND source = $2`, [meetingId, STAGED_SOURCE]);
    }
    for (const p of out.people) {
      const pid = person(p.person);
      if (!pid) { items.skippedNoPerson += 1; continue; }
      if (p.role) {
        const r = await exec('role', `INSERT INTO mn_role_trajectory_points (person_id, meeting_id, scope_id, role_label, confidence, source)
           VALUES ($1::uuid, $2::uuid, NULL, $3, $4, $5)`,
          [pid, meetingId, p.role, p.roleConfidence, STAGED_SOURCE]);
        if (r) items.roles += 1;
      }
      if (p.speechQuality != null || p.entropyPct != null || p.followedUp > 0) {
        const r = await exec('speechQuality', `INSERT INTO mn_speech_quality
             (meeting_id, person_id, entropy_pct, followed_up_count, quality_score, sample_quotes, source)
           VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::jsonb, $7)
           ON CONFLICT (meeting_id, person_id) DO UPDATE
             SET entropy_pct = EXCLUDED.entropy_pct, followed_up_count = EXCLUDED.followed_up_count,
                 quality_score = EXCLUDED.quality_score, sample_quotes = EXCLUDED.sample_quotes, source = EXCLUDED.source
             WHERE ${NOT_HUMAN('mn_speech_quality')}`,
          [meetingId, pid, p.entropyPct ?? 0, p.followedUp, Math.round((p.speechQuality ?? 0) * 100),
            JSON.stringify(p.sampleQuotes), STAGED_SOURCE]);
        if (r) items.speechQuality += 1;
      }
      for (const s of p.silence) {
        const r = await exec('silence', `INSERT INTO mn_silence_signals
             (meeting_id, person_id, topic_id, state, prior_topics_spoken, anomaly_score, source)
           VALUES ($1::uuid, $2::uuid, $3, $4, 0, $5, $6)
           ON CONFLICT (meeting_id, person_id, topic_id) DO UPDATE
             SET state = EXCLUDED.state, anomaly_score = EXCLUDED.anomaly_score, source = EXCLUDED.source
             WHERE ${NOT_HUMAN('mn_silence_signals')}`,
          [meetingId, pid, s.topic.slice(0, 80), s.state, Math.round(s.anomalyScore * 100), STAGED_SOURCE]);
        if (r) items.silence += 1;
      }
    }
  }

  if (okBranches.has('meta')) {
    const q = out.decisionQuality;
    if (q) {
      const r = await exec('decisionQuality', `INSERT INTO mn_decision_quality
           (meeting_id, overall, clarity, actionable, traceable, falsifiable, aligned, notes, source)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
         ON CONFLICT (meeting_id) DO UPDATE
           SET overall = EXCLUDED.overall, clarity = EXCLUDED.clarity, actionable = EXCLUDED.actionable,
               traceable = EXCLUDED.traceable, falsifiable = EXCLUDED.falsifiable, aligned = EXCLUDED.aligned,
               notes = EXCLUDED.notes, source = EXCLUDED.source, computed_at = NOW()
           WHERE ${NOT_HUMAN('mn_decision_quality')}`,
        [meetingId, q.overall, q.clarity, q.actionable, q.traceable, q.falsifiable, q.aligned, JSON.stringify(q.notes), STAGED_SOURCE]);
      if (r) items.meta += 1;
    }
    const n = out.necessity;
    if (n) {
      const r = await exec('necessity', `INSERT INTO mn_meeting_necessity (meeting_id, verdict, suggested_duration_min, reasons, source)
         VALUES ($1::uuid, $2, $3, $4::jsonb, $5)
         ON CONFLICT (meeting_id) DO UPDATE
           SET verdict = EXCLUDED.verdict, suggested_duration_min = EXCLUDED.suggested_duration_min,
               reasons = EXCLUDED.reasons, source = EXCLUDED.source, computed_at = NOW()
           WHERE ${NOT_HUMAN('mn_meeting_necessity')}`,
        [meetingId, n.verdict, n.suggestedDurationMin, JSON.stringify(n.reasons), STAGED_SOURCE]);
      if (r) items.meta += 1;
    }
    if (out.emotionCurve.length > 0) {
      const startByN = new Map(stage0.turns.map((t) => [t.n, t.start]));
      // 无真实时间戳时按 turn 均分到建议时长（秒），不得把 turn 序号直接当秒——
      // 那会把曲线压缩到左端 16%（turn 1~10 vs 时长 3600s）
      const totalSec = Math.max(60, Number(out.necessity?.suggestedDurationMin ?? 60) * 60);
      const maxTurn = Math.max(1, ...out.emotionCurve.map((e) => Number(e.turn) || 0));
      const unit = totalSec / maxTurn;
      const samples = out.emotionCurve.map((e) => {
        const st = startByN.get(e.turn);
        const tSec = st != null && Number.isFinite(st) && st > 0 ? Math.floor(Number(st)) : Math.round((Number(e.turn) - 0.5) * unit);
        return {
          t_sec: tSec,
          turn: e.turn,
          valence: e.valence,
          intensity: e.intensity,
          ...(e.label ? { tag: e.label } : {}),
        };
      });
      const peaks = samples.filter((s) => s.valence < 0 && s.intensity >= 0.6).map((s) => ({ t_sec: s.t_sec, turn: s.turn, intensity: s.intensity }));
      const r = await exec('affectCurve', `INSERT INTO mn_affect_curve (meeting_id, samples, tension_peaks, insight_points, source)
         VALUES ($1::uuid, $2::jsonb, $3::jsonb, '[]'::jsonb, $4)
         ON CONFLICT (meeting_id) DO UPDATE
           SET samples = EXCLUDED.samples, tension_peaks = EXCLUDED.tension_peaks,
               source = EXCLUDED.source, computed_at = NOW()
           WHERE ${NOT_HUMAN('mn_affect_curve')}`,
        [meetingId, JSON.stringify(samples), JSON.stringify(peaks), STAGED_SOURCE]);
      if (r) items.meta += 1;
    }
  }

  // ── L1 边 ──
  let workspaceId = args.workspaceId;
  if (!workspaceId) {
    const r = await exec('workspace', `SELECT workspace_id::text AS workspace_id FROM assets WHERE id = $1::text`, [meetingId]);
    workspaceId = r?.rows?.[0]?.workspace_id ?? null;
  }
  const endpoint = (localId: string) => nodeIds.get(localId) ?? args.skeletonIds[localId] ?? null;
  const inputs: RelationInput[] = [];
  let dropped = 0;
  for (const r of args.relations) {
    const src = endpoint(r.src);
    const dst = endpoint(r.dst);
    if (!src || !dst || !workspaceId) { dropped += 1; continue; }
    inputs.push({
      workspaceId, srcType: src.type, srcId: src.id, dstType: dst.type, dstId: dst.id, rel: r.rel, layer: 'L1', meetingId,
      evidence: r.anchorTurns.map((turn, i) => ({ turn, ...(i === 0 && r.quote ? { quote: r.quote } : {}) })),
      createdBy: 'llm', status: 'active', runId: args.runId, promptVersion: STAGE3_PROMPT_VERSION,
    });
  }
  let relations: Stage3PersistResult['relations'] = null;
  if (workspaceId) {
    const complete = okBranches.has('knowledge') && okBranches.has('tension');
    try {
      if (complete) {
        const res = await replaceRelationsForSource(db, { meetingId, layer: 'L1', promptVersion: STAGE3_PROMPT_VERSION, runId: args.runId, relations: inputs });
        relations = { ...res, skipped: false, dropped };
      } else {
        // 有分路失败：只 upsert，不按来源撤回旧边
        let written = 0;
        for (const r of inputs) if (await upsertRelation(db, r)) written += 1;
        relations = { written, retracted: 0, skippedHuman: 0, skippedRejected: 0, skipped: true, dropped };
      }
    } catch (e) {
      errors.push(`relations: ${(e as Error).message}`);
    }
  }
  void ENTITY_NODE_TYPE;
  return { items, retracted, relations, errors };
}

// ---------- 编排 ----------

export interface Stage3Input {
  checkpoint?: import('./checkpoint.js').StageCheckpoint;
  meetingId: string;
  workspaceId: string | null;
  runId: string | null;
  title: string;
  stage0: Stage0Result;
  resolved: ResolveResult;
  persistedIds: Record<string, { type: string; id: string }>;
  roster?: Pick<RosterLike, 'resolve' | 'match'> | null;
  branches?: 2 | 4;
  /** 先跑 1 路写前缀缓存，再并行其余路（MN_STAGED_STAGE3_WARMUP=1） */
  warmup?: boolean;
  /** 预热路结束后等待多久再并行其余路（智谱缓存异步生效） */
  warmupDelayMs?: number;
  personaByAxis?: Record<string, string>;
  decorators?: string[];
  maxTranscriptChars?: number;
  maxTokens?: number;
  /** false：只解析不落库（评估脚本用） */
  persist?: boolean;
}

export interface Stage3Result {
  promptVersion: string;
  branches: 2 | 4;
  output: Stage3Output;
  relations: Stage3Relation[];
  persisted: Stage3PersistResult | null;
  issues: string[];
  errors: string[];
  stats: {
    groups: number;
    calls: number;
    failedGroups: number;
    okBranches: Stage3Branch[];
    items: Record<string, number>;
    relations: number;
    droppedItems: number;
    droppedRelations: number;
    quotes: QuoteStats;
    transcriptChars: number;
    transcriptTruncated: boolean;
    evidenceReview?: SourceReview;
    unverifiedBeliefClaims?: number;
    evidenceRepair?: { attempted: boolean; accepted: number; failed: boolean };
    /** 是否用了「预热后并行」 */
    warmup: boolean;
    durationMs: number;
  };
}

export const DEFAULT_STAGE3_MAX_CHARS = 80000;

export async function runStage3(deps: Pick<MeetingNotesDeps, 'llm' | 'db'>, input: Stage3Input): Promise<Stage3Result> {
  const t0 = Date.now();
  const branches = input.branches ?? 4;
  const groups = planStage3Groups(branches);
  const sk = input.resolved.skeleton;
  const anchorSet = new Set<number>();
  for (const list of [sk.decisions, sk.commitments, sk.assumptions, sk.openQuestions, sk.risks, sk.claims] as Array<Array<{ anchorTurns: number[] }>>) {
    for (const n of list) for (const a of n.anchorTurns) anchorSet.add(a);
  }
  const tr = renderTranscriptForStage3(input.stage0, anchorSet, input.maxTranscriptChars ?? DEFAULT_STAGE3_MAX_CHARS);
  const system = buildStage3SystemPrompt();
  const prefix = buildStage3SharedPrefix({ title: input.title, stage0: input.stage0, skeleton: sk, transcript: tr.text });
  const ctx: Stage3ParseContext = { stage0: input.stage0, skeletonIds: input.persistedIds };

  const output = emptyStage3Output();
  const issues: string[] = [];
  const errors: string[] = [];
  const quotes: QuoteStats = { checked: 0, matched: 0 };
  const okBranches = new Set<Stage3Branch>();
  let calls = 0;
  const evidenceReview: SourceReview = {};
  let rejectedBelief = false, rejectedTension = false;
  let failedGroups = 0;
  let droppedItems = 0;

  const warmup = input.warmup === true && groups.length > 1;
  const runGroup = async (group: Stage3Branch[]): Promise<void> => {
    const user = prefix + '\n' + buildStage3BranchTask({ branches: group, personaByAxis: input.personaByAxis, decorators: input.decorators });
    // 张力/共识是解读型任务：低温下模型倾向交白卷（tension_empty），起点更高、重试再升
    const temps = group.includes('tension') ? [0.45, 0.6] : [0.2, 0.4];
    let lastErr = '';
    const cacheKey = JSON.stringify(['interpret', group, system, user, input.persistedIds, input.maxTokens]);
    const prior = await input.checkpoint?.get<ParseStage3Result>(cacheKey);
    for (const temperature of temps) {
      if (!prior) calls += 1;
      try {
        const parsed = prior ?? parseStage3Output(await deps.llm.completeWithSystem(system, user, {
          temperature,
          maxTokens: input.maxTokens ?? 4000,
          responseFormat: 'json',
          ...(warmup ? { cachePrefix: prefix } : {}),
        }), group, ctx);
        if (!parsed.ok) { lastErr = `${group.join('+')}: ${parsed.issues.join('; ')}`; continue; }
        if (!prior) await input.checkpoint?.put(cacheKey, parsed);
        Object.assign(evidenceReview, parsed.review);
        rejectedBelief ||= !!parsed.rejectedClaims?.belief;
        rejectedTension ||= !!parsed.rejectedClaims?.tension;
        for (const b of group) {
          for (const k of BRANCH_KEYS[b]) (output as any)[k] = (parsed.output as any)[k];
          okBranches.add(b);
        }
        for (const x of parsed.issues) issues.push(`${group.join('+')}: ${x}`);
        quotes.checked += parsed.quotes.checked;
        quotes.matched += parsed.quotes.matched;
        droppedItems += parsed.dropped;
        return;
      } catch (e) {
        lastErr = `${group.join('+')}: LLM 调用失败 ${(e as Error).message}`;
      }
    }
    failedGroups += 1;
    errors.push(lastErr);
  };

  if (warmup) {
    // 第 1 路单独跑完（写入前缀缓存），其余路并行复用；预热路失败不影响其余路
    await runGroup(groups[0]);
    if (input.warmupDelayMs && input.warmupDelayMs > 0) await new Promise((r) => setTimeout(r, input.warmupDelayMs));
    await Promise.all(groups.slice(1).map(runGroup));
  } else {
    await Promise.all(groups.map(runGroup));
  }

  // One joint evidence lookup per meeting. Merge only additions that survive source validation.
  const evidenceRepair = { attempted: false, accepted: 0, failed: false };
  const weakTensions = output.tensions.filter(t => !hasTwoPositions(t));
  const weakBeliefs = output.newCognition.filter(n => !n.evidence);
  const noPeople = !input.stage0.speakers.some(s => s.personId || identifiableName(s.label)) &&
    !output.people.some(p => identifiableName(p.person.name) && hasAttendanceEvidence(input.stage0, p.person.name));
  const checkPeople = okBranches.has('people') && (noPeople || rejectedBelief || weakBeliefs.length > 0 ||
    (!output.newCognition.length && !evidenceReview.belief));
  const checkTensions = okBranches.has('tension') && (rejectedTension || weakTensions.length > 0 ||
    (!output.tensions.length && !evidenceReview.tension));
  if (rejectedBelief && !output.newCognition.length) delete evidenceReview.belief;
  if (rejectedTension && !output.tensions.length) delete evidenceReview.tension;
  if ((checkPeople || checkTensions) && input.stage0.turns.length) {
    evidenceRepair.attempted = true;
    const branchesToCheck: Stage3Branch[] = [];
    if (checkPeople) branchesToCheck.push('people');
    if (checkTensions) branchesToCheck.push('tension');
    const questions = {
      tension: weakTensions.map(t => ({ localId: t.localId, topic: t.topic, between: t.between })),
      belief: weakBeliefs.map(b => ({ person: b.person, before: b.before, after: b.after })),
    };
    const task = buildStage3BranchTask({ branches: branchesToCheck });
    const instruction = '复核缺项一次。只补有原文依据的缺项，保留已有议题及人物标识。核对不同主张、人物和变化过程。原文不足时填写 Review，禁止把沉默当表态。';
    try {
      calls++;
      const raw = await deps.llm.completeWithSystem(system, [prefix, task, instruction, JSON.stringify(questions)].join('\n'), {
        temperature: 0.1, maxTokens: input.maxTokens ?? 4000, responseFormat: 'json', ...(warmup ? { cachePrefix: prefix } : {}),
      });
      const patch = parseStage3Output(raw, branchesToCheck, ctx);
      if (!patch.ok) throw new Error('invalid evidence response');
      const key = normalizeQuoteText;
      if (checkTensions) {
        const wasEmpty = !output.tensions.length;
        for (const candidate of patch.output.tensions) {
          const original = weakTensions.find(t => t.localId === candidate.localId && key(t.topic) === key(candidate.topic));
          if (original) {
            const merged = [...original.quotes];
            for (const q of candidate.quotes) {
              const match = merged.findIndex(m => (m.side.refId || m.side.name) === (q.side.refId || q.side.name) && key(m.quote) === key(q.quote));
              if (match < 0) merged.push(q);
              else if (q.stance && !merged[match].stance) merged[match] = q;
            }
            if (!hasTwoPositions({ ...original, evidence: candidate.evidence, conflict: candidate.conflict || original.conflict, quotes: merged })) continue;
            original.evidence = candidate.evidence;
            original.inferredFrom = null;
            original.conflict = candidate.conflict || original.conflict;
            original.quotes = merged;
            original.anchorTurns = [...new Set([...original.anchorTurns, ...merged.flatMap(q => q.turn ? [q.turn] : [])])];
          } else if (wasEmpty && hasTwoPositions(candidate) &&
              !output.tensions.some(t => t.localId === candidate.localId || key(t.topic) === key(candidate.topic))) {
            output.tensions.push(candidate);
          } else continue;
          evidenceRepair.accepted++;
        }
        if (!output.tensions.length && !patch.output.tensions.length && !patch.rejectedClaims?.tension && patch.review?.tension) evidenceReview.tension = patch.review.tension;
      }
      if (checkPeople) {
        const wasEmpty = !output.newCognition.length;
        for (const candidate of patch.output.newCognition.filter(n => n.evidence)) {
          const matches = weakBeliefs.filter(n => (n.person?.refId || n.person?.name) === (candidate.person?.refId || candidate.person?.name)
            && ((key(n.before) === key(candidate.before) && key(n.after) === key(candidate.after)) || n.anchorTurns.some(t => candidate.anchorTurns.includes(t))));
          const original = matches.length === 1 ? matches[0] : undefined;
          if (original) Object.assign(original, candidate);
          else if (wasEmpty && !output.newCognition.some(n => n.person?.name === candidate.person?.name && key(n.after) === key(candidate.after))) output.newCognition.push(candidate);
          else continue;
          evidenceRepair.accepted++;
        }
        if (noPeople) for (const p of patch.output.people) {
          if (!identifiableName(p.person.name) || !p.sampleQuotes.length || output.people.some(n => n.person.name === p.person.name)) continue;
          const attributed = validateSideQuotes(p.sampleQuotes.map(q => ({ ...q, side: p.person })), [], input.stage0, { checked: 0, matched: 0 });
          if (!attributed.some(q => !q.reported)) continue;
          output.people.push(p);
          evidenceRepair.accepted++;
        }
        if (!output.newCognition.length && !patch.output.newCognition.length && !patch.rejectedClaims?.belief && patch.review?.belief) evidenceReview.belief = patch.review.belief;
      }
    } catch {
      evidenceRepair.failed = true;
      issues.push('证据复核未取得可解析结果');
    }
  }

  const unverifiedBeliefClaims = output.newCognition.filter(n => !n.evidence).length;
  if (unverifiedBeliefClaims) {
    output.newCognition = output.newCognition.filter(n => n.evidence);
    delete evidenceReview.belief;
  }

  const rel = buildStage3Relations(output, input.persistedIds);
  let persisted: Stage3PersistResult | null = null;
  if (input.persist !== false && okBranches.size > 0) {
    persisted = await persistStage3(deps, {
      meetingId: input.meetingId,
      workspaceId: input.workspaceId,
      runId: input.runId,
      out: output,
      okBranches,
      relations: rel.relations,
      skeletonIds: input.persistedIds,
      stage0: input.stage0,
      roster: input.roster ?? null,
    });
    for (const e of persisted.errors) errors.push(e);
  }
  const items = Object.fromEntries(
    (Object.keys(output) as Array<keyof Stage3Output>).map((k) => {
      const v = output[k];
      return [k, Array.isArray(v) ? v.length : v ? 1 : 0];
    }),
  );
  return {
    promptVersion: STAGE3_PROMPT_VERSION,
    branches,
    output,
    relations: rel.relations,
    persisted,
    issues,
    errors,
    stats: {
      groups: groups.length,
      calls,
      failedGroups,
      okBranches: Array.from(okBranches),
      items,
      relations: rel.relations.length,
      droppedItems,
      droppedRelations: rel.dropped,
      quotes,
      transcriptChars: tr.chars,
      transcriptTruncated: tr.truncated,
      evidenceReview, evidenceRepair, unverifiedBeliefClaims,
      warmup,
      durationMs: Date.now() - t0,
    },
  };
}
