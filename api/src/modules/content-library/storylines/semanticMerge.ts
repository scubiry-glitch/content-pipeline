// storylines/semanticMerge.ts — 故事线语义合并（同一 scope 内意思相同、说法不同的开放问题合成一条线）
//
// 背景：议题谱系按问题原文做身份键，跨会议只有一字不差才会合并；实测 1,625 个问题里 1,579 个只出现 1 次，
// 故事线全是单点，因果分析无从谈起。
//
// 做法：
//   - LLM 只负责“哪些问题在讲同一件事”的分组建议，一个 scope 一次调用；
//   - 代码校验：id 必须存在、每个问题只进一组、一组至少跨 2 场会议（同场会议内的近义问题不单独成线）；
//   - 结果按问题集合 hash 缓存在 content_storyline_groupings；同一集合 0 次 LLM；
//   - 不给 LLM 时（会议运行时的路径）沿用该 scope 最近一次分组，新问题等下一次手动合并；
//   - 合并线身份键 sem:<锚点问题 id>（锚点 = 最早出现的问题），被吸收的单条线标 merged_into，不删除。

import { createHash } from 'node:crypto';
import type { LLMAdapter } from '../types.js';
import { topicKey, unionMembers, type LineageChainEvent, type TopicLineageInput, type HealthState } from './engine.js';
import type { StorylineQueryClient } from './repository.js';

export interface SemanticQuestion {
  id: string;
  text: string;
  meetingId: string | null;
  at: string | null;
}

export interface SemanticGroup {
  label: string;
  questionIds: string[];
}

export const MAX_SEMANTIC_QUESTIONS = 200;
const LABEL_MAX = 40;

export function questionSetHash(questions: SemanticQuestion[]): string {
  const canon = [...questions]
    .map((q) => `${q.id}|${String(q.text ?? '').trim()}`)
    .sort()
    .join('\n');
  return createHash('sha256').update(canon).digest('hex');
}

export const SEMANTIC_SYSTEM_PROMPT = `你是会议知识整理助手。下面是同一个项目里、来自不同会议的“未决问题”。
请找出在讲同一件事的问题（同一个待决事项在不同会议里被换了说法、或被推进 / 细化），把它们归为一组。
要求：
- 只归并确实是同一件事的问题；只是同一大领域（比如都和“房源”有关）但不是同一个待决事项的，不要归并；
- 每个问题最多出现在一个组里；不需要归组的问题不要输出；
- 每组给一个 8–20 字的中文标签，概括这件事本身（例如“1 月 1 日上线内容与亮点”）；
- 只输出 JSON：{"groups":[{"label":"...","question_ids":["...","..."]}]}`;

export function buildGroupingPrompt(questions: SemanticQuestion[]): string {
  const lines = [...questions]
    .sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')) || a.id.localeCompare(b.id))
    .map((q) => `- id=${q.id} | ${String(q.at ?? '').slice(0, 10) || '日期未知'} | ${String(q.text).trim().slice(0, 200)}`);
  return `共 ${questions.length} 个问题：\n${lines.join('\n')}`;
}

function extractJson(raw: string): any {
  const text = String(raw ?? '').trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(body.slice(start, end + 1)); } catch { return null; }
}

/** 校验 LLM 输出：id 合法、不重复使用、每组 ≥2 条且跨 ≥2 场会议 */
export function parseSemanticGroups(raw: string, questions: SemanticQuestion[]): SemanticGroup[] {
  return tryParseSemanticGroups(raw, questions) ?? [];
}

/** 同上，但输出不是合法 JSON（被截断 / 格式错）时返回 null——调用方据此不写缓存、下次重试 */
export function tryParseSemanticGroups(raw: string, questions: SemanticQuestion[]): SemanticGroup[] | null {
  const parsed = extractJson(raw);
  if (!parsed || !Array.isArray(parsed.groups)) return null;
  const groups = parsed.groups;
  const byId = new Map(questions.map((q) => [q.id, q]));
  const used = new Set<string>();
  const out: SemanticGroup[] = [];
  for (const g of groups) {
    const ids: string[] = [];
    for (const rawId of Array.isArray(g?.question_ids) ? g.question_ids : []) {
      const id = String(rawId);
      if (byId.has(id) && !used.has(id) && !ids.includes(id)) ids.push(id);
    }
    if (ids.length < 2) continue;
    const meetings = new Set(ids.map((id) => byId.get(id)!.meetingId).filter(Boolean));
    if (meetings.size < 2) continue;
    for (const id of ids) used.add(id);
    const earliest = [...ids].sort((a, b) =>
      String(byId.get(a)!.at ?? '9999').localeCompare(String(byId.get(b)!.at ?? '9999')) || a.localeCompare(b))[0];
    const label = String(g?.label ?? '').trim().slice(0, LABEL_MAX) || String(byId.get(earliest)!.text).trim().slice(0, LABEL_MAX);
    out.push({ label, questionIds: ids });
  }
  return out;
}

const HEALTH_RANK: Record<HealthState, number> = { alive: 0, endangered: 1, dead: 2 };
const ts = (v: string | null | undefined) => (v ? Date.parse(v) : Number.NaN);

function birthAt(t: TopicLineageInput): number {
  const b = t.chain.find((e) => e.role === 'birth') ?? t.chain[0];
  const v = ts(b?.at ?? t.lastActiveAt);
  return Number.isNaN(v) ? Number.POSITIVE_INFINITY : v;
}

/** 纯函数：把分组应用到本次输入的议题上。组里在本次输入中不足 2 条 → 不合并。 */
export function applySemanticGroups(topics: TopicLineageInput[], groups: SemanticGroup[]): TopicLineageInput[] {
  if (groups.length === 0) return topics;
  const byQ = new Map<string, TopicLineageInput>();
  for (const t of topics) if (t.sourceQuestionId) byQ.set(String(t.sourceQuestionId), t);
  const consumed = new Set<TopicLineageInput>();
  const merged: TopicLineageInput[] = [];

  for (const g of groups) {
    const members = g.questionIds.map((id) => byQ.get(id)).filter((t): t is TopicLineageInput => !!t && !consumed.has(t));
    if (members.length < 2) continue;
    // 分组缓存是 LLM 当时校验的；会议映射（同一场会议的多份文档）可能之后才建立 → 应用时再查一次跨 ≥2 场
    const meetingsOf = new Set(members.flatMap((m) => m.chain.map((e) => e.meeting_id)));
    if (meetingsOf.size < 2) continue;
    members.sort((a, b) => birthAt(a) - birthAt(b) || String(a.sourceQuestionId).localeCompare(String(b.sourceQuestionId)));
    const anchor = members[0];
    for (const m of members) consumed.add(m);

    const chain: LineageChainEvent[] = [];
    for (const m of members) {
      for (const e of m.chain) {
        const role = e.role === 'birth' && m !== anchor ? 'mention' : e.role;
        chain.push({ ...e, role, question_id: m.sourceQuestionId ?? null });
      }
    }
    chain.sort((a, b) => {
      const ta = ts(a.at ?? null); const tb = ts(b.at ?? null);
      const na = Number.isNaN(ta) ? Number.POSITIVE_INFINITY : ta;
      const nb = Number.isNaN(tb) ? Number.POSITIVE_INFINITY : tb;
      return na - nb || (a.role === 'birth' ? -1 : b.role === 'birth' ? 1 : 0);
    });

    let latest = members[0];
    for (const m of members) if ((ts(m.lastActiveAt) || 0) > (ts(latest.lastActiveAt) || 0)) latest = m;
    const sameLatest = members.filter((m) => m.lastActiveAt === latest.lastActiveAt);
    const healthState = sameLatest.reduce<HealthState>(
      (h, m) => (HEALTH_RANK[m.healthState] < HEALTH_RANK[h] ? m.healthState : h), latest.healthState);

    const absorbs = new Set<string>();
    for (const m of members) {
      absorbs.add(topicKey(m.topic));
      if (m !== anchor && m.sourceQuestionId) absorbs.add(`sem:${m.sourceQuestionId}`);
    }

    merged.push({
      topic: g.label,
      sourceQuestionId: anchor.sourceQuestionId,
      identityKey: `sem:${anchor.sourceQuestionId}`,
      birthMeetingId: anchor.birthMeetingId,
      healthState,
      lastActiveAt: latest.lastActiveAt,
      chain,
      extraMembers: unionMembers(members.flatMap(m => m.extraMembers ?? [])),
      mentionCount: new Set(chain.map((e) => e.meeting_id)).size,
      absorbs: [...absorbs],
    });
  }

  if (merged.length === 0) return topics;
  return [...topics.filter((t) => !consumed.has(t)), ...merged];
}

async function loadGrouping(db: StorylineQueryClient, workspaceId: string, scopeId: string, hash?: string): Promise<SemanticGroup[] | null> {
  const r = hash
    ? await db.query(
        `SELECT groups FROM content_storyline_groupings WHERE workspace_id = $1::uuid AND scope_id = $2::uuid AND input_hash = $3`,
        [workspaceId, scopeId, hash])
    : await db.query(
        `SELECT groups FROM content_storyline_groupings WHERE workspace_id = $1::uuid AND scope_id = $2::uuid
          ORDER BY created_at DESC, id DESC LIMIT 1`,
        [workspaceId, scopeId]);
  return r.rows[0] ? (r.rows[0].groups as SemanticGroup[]) : null;
}

export interface SemanticGroupArgs {
  workspaceId: string;
  scopeId: string | null;
  topics: TopicLineageInput[];
  questions: SemanticQuestion[];
  /** 给了才可能调 LLM（手动合并 / 脚本）；不给只用缓存 */
  llm?: LLMAdapter;
  model?: string;
}

export interface SemanticGroupResult {
  topics: TopicLineageInput[];
  groups: SemanticGroup[];
  llmCalls: number;
  source: 'none' | 'cache' | 'latest' | 'llm';
}

/** 取分组（缓存 → LLM → 最近一次）并应用到议题上。只对有 scope 的计算生效。 */
export async function semanticGroupTopics(db: StorylineQueryClient, args: SemanticGroupArgs): Promise<SemanticGroupResult> {
  const workspaceId = String(args.workspaceId ?? '').trim();
  if (!workspaceId) throw new Error('semanticGroupTopics: workspaceId is required');
  const none: SemanticGroupResult = { topics: args.topics, groups: [], llmCalls: 0, source: 'none' };
  if (!args.scopeId || args.questions.length < 2) return none;

  const questions = args.questions.slice(0, MAX_SEMANTIC_QUESTIONS);
  const hash = questionSetHash(questions);
  let groups = await loadGrouping(db, workspaceId, args.scopeId, hash);
  let source: SemanticGroupResult['source'] = 'cache';
  let llmCalls = 0;

  if (!groups && args.llm) {
    // 提示词里用 q1..qN 短编号：长 UUID 让输出过长被截断、也容易被模型改写，整组解析失败
    const keyed = questions.map((q, i) => ({ ...q, id: `q${i + 1}` }));
    const back = new Map(keyed.map((q, i) => [q.id, questions[i].id]));
    const raw = await args.llm.completeWithSystem(SEMANTIC_SYSTEM_PROMPT, buildGroupingPrompt(keyed), {
      temperature: 0, maxTokens: 8000, responseFormat: 'json',
    });
    llmCalls = 1;
    const parsed = tryParseSemanticGroups(raw, keyed);
    if (parsed === null) {
      console.warn(`[semanticMerge] scope ${args.scopeId} LLM 输出无法解析（${String(raw ?? '').length} 字），不写缓存，下次重试`);
      return { topics: args.topics, groups: [], llmCalls, source: 'none' };
    }
    groups = parsed.map((g) => ({ label: g.label, questionIds: g.questionIds.map((k) => back.get(k)!) }));
    source = 'llm';
    await db.query(
      `INSERT INTO content_storyline_groupings (workspace_id, scope_id, input_hash, question_count, groups, model)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5::jsonb, $6)
       ON CONFLICT (workspace_id, scope_id, input_hash) DO UPDATE SET groups = EXCLUDED.groups, created_at = NOW()`,
      [workspaceId, args.scopeId, hash, questions.length, JSON.stringify(groups), args.model ?? null],
    );
  }
  if (!groups) {
    groups = await loadGrouping(db, workspaceId, args.scopeId);
    source = 'latest';
  }
  if (!groups || groups.length === 0) return { ...none, llmCalls, source: groups ? source : 'none' };
  return { topics: applySemanticGroups(args.topics, groups), groups, llmCalls, source };
}
