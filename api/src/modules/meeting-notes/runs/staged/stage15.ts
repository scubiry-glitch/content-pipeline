// runs/staged/stage15.ts — Stage 1.5 身份解析 + 落库（ADR-005 §6 Stage 1.5 / G1.4）
//
// 解析：人物 refId(P:xx) → 花名册 roster.resolve(name) → Stage 0 注册表名字/别名精确匹配；
//       主体 refId(E:xx) → 注册表名字/别名精确匹配。
//       未命中的人物进 mn_unresolved_mentions 复核队列，**数据行照常落库**（person_id NULL + raw_name）。
// 落库：节点走 NodeIdentityWriter（source='staged'，重跑时按 anchor+相似度复用 id），
//       L1 边走 replaceRelationsForSource（来源 = stage1）。
// 回填：复核确认人物后 backfillResolvedPerson 按 raw_name 把空的 person_id 补上。

import { randomUUID } from 'node:crypto';
import type { DatabaseAdapter, MeetingNotesDeps } from '../../types.js';
import { NODE_SPECS, NodeIdentityWriter } from '../nodeIdentity.js';
import { replaceRelationsForSource, type RelationInput, type ReplaceResult } from '../../relations/relationStore.js';
import { normalizeName } from '../../parse/nameNormalize.js';
import { resolveCommitmentDueDate } from '../../parse/dueDateResolver.js';
import { meetingChannelPerson, type Stage0Input, type Stage0Result } from './stage0.js';
import type { MergedSkeleton, SkRef } from './stage1.js';

export const STAGED_SOURCE = 'staged';
export const ENTITY_NODE_TYPE = 'content.entity';

export interface ResolvedPersonRef extends SkRef { personId: string | null }
export interface ResolvedEntityRef extends SkRef { entityId: string | null }

type Resolve<T> = {
  [K in keyof T]: K extends 'proposer' | 'owner' | 'speaker' | 'person'
    ? ResolvedPersonRef | null
    : K extends 'about'
      ? ResolvedEntityRef[]
      : T[K];
};

export interface ResolvedSkeleton {
  decisions: Array<Resolve<MergedSkeleton['decisions'][number]>>;
  commitments: Array<Resolve<MergedSkeleton['commitments'][number]> & { owner: ResolvedPersonRef | null }>;
  assumptions: MergedSkeleton['assumptions'];
  openQuestions: Array<Resolve<MergedSkeleton['openQuestions'][number]>>;
  risks: Array<Resolve<MergedSkeleton['risks'][number]> & { about: ResolvedEntityRef[] }>;
  claims: Array<Resolve<MergedSkeleton['claims'][number]>>;
  stances: Array<Resolve<NonNullable<MergedSkeleton['stances']>[number]>>;
  agendaItems: NonNullable<MergedSkeleton['agendaItems']>;
  relations: MergedSkeleton['relations'];
}

export interface ResolveResult {
  skeleton: ResolvedSkeleton;
  /** 去重后的未解析人名（按出现顺序） */
  unresolvedPeople: string[];
  /** E:xx → entityId（关系 about 的终点用） */
  entityRefs: Record<string, string>;
  stats: { peopleResolved: number; peopleUnresolved: number; entitiesResolved: number; entitiesUnresolved: number };
}

export interface RosterLike {
  resolve(rawName: string): string | null;
  match?: Stage0Input['matchSpeaker'];
  flushUnresolved?(deps: MeetingNotesDeps, meetingId: string): Promise<number>;
}

function key(s: string): string {
  return normalizeName(s).toLowerCase().replace(/\s+/g, '');
}

function nameIndex(entries: Array<{ id: string; name: string; aliases: string[] }>): Map<string, string> {
  const m = new Map<string, string>();
  for (const e of entries) {
    for (const n of [e.name, ...e.aliases]) {
      const k = key(String(n ?? ''));
      if (k && !m.has(k)) m.set(k, e.id);
    }
  }
  return m;
}

export function resolveIdentities(
  skeleton: MergedSkeleton,
  args: { stage0: Stage0Result; roster?: RosterLike | null },
): ResolveResult {
  const { stage0, roster } = args;
  const people = nameIndex(stage0.people);
  const entities = nameIndex(stage0.entities);
  const stats = { peopleResolved: 0, peopleUnresolved: 0, entitiesResolved: 0, entitiesUnresolved: 0 };
  const unresolved: string[] = [];

  const person = (r: SkRef | null | undefined): ResolvedPersonRef | null => {
    if (!r) return null;
    const channel = meetingChannelPerson(stage0.speakers, r.name, roster);
    let personId: string | null = null;
    if (channel !== undefined) personId = channel;
    else if (r.refId && stage0.refMap.people[r.refId]) personId = stage0.refMap.people[r.refId];
    else if (r.name) personId = roster ? roster.resolve(r.name) : people.get(key(r.name)) ?? null;
    if (personId) stats.peopleResolved += 1;
    else if (r.name) {
      stats.peopleUnresolved += 1;
      const n = normalizeName(r.name) || r.name;
      if (!unresolved.includes(n)) unresolved.push(n);
    }
    const refId = channel === undefined ? r.refId : stage0.people.find(p => p.id === channel)?.ref ?? null;
    return { ...r, refId, personId };
  };
  const entity = (r: SkRef): ResolvedEntityRef => {
    let entityId: string | null = null;
    if (r.refId && stage0.refMap.entities[r.refId]) entityId = stage0.refMap.entities[r.refId];
    else if (r.name) entityId = entities.get(key(r.name)) ?? null;
    if (entityId) stats.entitiesResolved += 1;
    else stats.entitiesUnresolved += 1;
    return { ...r, entityId };
  };

  const out: ResolvedSkeleton = {
    decisions: skeleton.decisions.map((d) => ({ ...d, proposer: person(d.proposer) })),
    commitments: skeleton.commitments.map((c) => ({ ...c, owner: person(c.owner) })),
    assumptions: skeleton.assumptions.map((a) => ({ ...a })),
    openQuestions: skeleton.openQuestions.map((q) => ({ ...q, owner: person(q.owner) })),
    risks: skeleton.risks.map((r) => ({ ...r, about: r.about.map(entity) })),
    claims: skeleton.claims.map((k) => ({ ...k, speaker: person(k.speaker) })),
    stances: (skeleton.stances ?? []).map((st) => ({ ...st, person: person(st.person) })),
    agendaItems: (skeleton.agendaItems ?? []).map((t) => ({ ...t })),
    relations: skeleton.relations.map((r) => ({ ...r })),
  };
  return {
    skeleton: out,
    unresolvedPeople: unresolved,
    entityRefs: { ...stage0.refMap.entities },
    stats,
  };
}

// ---------- 落库 ----------

/** 与 riskHeatComputer 同口径：heat = 提及会议数(本场 1) × 严重度系数 */
const SEVERITY_HEAT: Record<string, number> = { low: 1, med: 2, high: 3, critical: 4 };

const PREFIX_TYPE: Record<string, string> = {
  D: NODE_SPECS.decisions.nodeType,
  C: NODE_SPECS.commitments.nodeType,
  A: NODE_SPECS.assumptions.nodeType,
  Q: NODE_SPECS.open_questions.nodeType,
  R: NODE_SPECS.risks.nodeType,
};

interface SummaryMarked {
  origin?: 'summary';
  summaryQuote?: string;
  summaryConflict?: { quote: string; note: string };
}

/** 承诺证据：逐字稿原话（有 turn），纪要补充 / 纪要矛盾各一条（source 区分） */
export function commitmentEvidence(c: SummaryMarked & { anchorTurns: number[]; quote?: string | null }): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (c.quote) out.push({ turn: c.anchorTurns[0], quote: c.quote });
  if (c.origin === 'summary' && c.summaryQuote) out.push({ source: 'summary', quote: c.summaryQuote });
  if (c.summaryConflict) out.push({ source: 'summary_conflict', quote: c.summaryConflict.quote, note: c.summaryConflict.note });
  return out;
}

export interface PersistResult {
  nodes: { decisions: number; commitments: number; assumptions: number; openQuestions: number; risks: number; claims: number; stances: number; agendaItems: number };
  retracted: number;
  relations: ReplaceResult & { dropped: number };
  unresolved: number;
  /** localId → 落库后的节点（Stage 2 把本场节点映射回 UUID 用；不写进 metadata） */
  ids: Record<string, { type: string; id: string }>;
}

export async function persistStagedSkeleton(
  deps: Pick<MeetingNotesDeps, 'db'>,
  args: {
    meetingId: string;
    workspaceId: string | null;
    runId: string | null;
    promptVersion: string;
    resolved: ResolveResult;
    roster?: RosterLike | null;
  },
): Promise<PersistResult> {
  const db = deps.db;
  const { meetingId, promptVersion, runId } = args;
  const sk = args.resolved.skeleton;
  const meta = (localId: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ stage: promptVersion, runId, localId, ...extra });
  // 纪要对账（G6.2）：纪要补充的节点标 origin，说法矛盾记 summaryConflict
  const summaryMeta = (n: SummaryMarked) => ({
    ...(n.origin ? { origin: n.origin, summaryQuote: n.summaryQuote ?? null } : {}),
    ...(n.summaryConflict ? { summaryConflict: n.summaryConflict } : {}),
  });
  const ids = new Map<string, { type: string; id: string }>();
  const nodes = { decisions: 0, commitments: 0, assumptions: 0, openQuestions: 0, risks: 0, claims: 0, stances: 0, agendaItems: 0 };
  let retracted = 0;
  const S = [STAGED_SOURCE];

  // 决策
  {
    const w = await NodeIdentityWriter.load(db, NODE_SPECS.decisions, meetingId, S);
    for (const d of sk.decisions) {
      const id = await w.write(
        `INSERT INTO mn_decisions
           (meeting_id, title, proposer_person_id, proposer_raw_name, based_on_ids, confidence, is_current, rationale, metadata, source)
         VALUES ($1::uuid, $2, $3::uuid, $4, $5::uuid[], $6, $7, $8, $9::jsonb, $10)`,
        [meetingId, d.title.slice(0, 500), d.proposer?.personId ?? null, d.proposer?.name || null, [],
          d.confidence ?? 0.6, true, d.rationale ?? null, meta(d.localId, { quote: d.quote ?? null, ...summaryMeta(d) }), STAGED_SOURCE],
        d.title, d.anchorTurns, { assignId: true },
      );
      if (id) ids.set(d.localId, { type: PREFIX_TYPE.D, id });
      nodes.decisions += 1;
    }
    retracted += (await w.finish()).length;
  }

  // 承诺：负责人未解析时 person_id 为空、raw_name 保留原名；相对截止日基于会议日期确定性换算
  {
    let meetingDateIso: string | null = null;
    if (sk.commitments.length > 0) {
      try {
        const mr = await db.query(
          `SELECT COALESCE(NULLIF(metadata->>'meeting_date', ''), created_at::text) AS dt FROM assets WHERE id = $1::text LIMIT 1`,
          [meetingId],
        );
        if (mr.rows[0]?.dt) meetingDateIso = new Date(mr.rows[0].dt).toISOString();
      } catch { /* fallback to today */ }
    }
    const w = await NodeIdentityWriter.load(db, NODE_SPECS.commitments, meetingId, S);
    for (const c of sk.commitments) {
      const resolvedDue = resolveCommitmentDueDate(c.due ?? null, c.text, meetingDateIso);
      const id = await w.write(
        `INSERT INTO mn_commitments
           (meeting_id, person_id, raw_name, text, due_at, state, progress, evidence_refs, source_turn, source)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5::timestamptz, $6, $7, $8::jsonb, $9, $10)`,
        [meetingId, c.owner?.personId ?? null, c.owner?.name || null, c.text, resolvedDue, 'on_track', 0,
          JSON.stringify(commitmentEvidence(c)), c.anchorTurns[0] ?? null, STAGED_SOURCE],
        c.text, c.anchorTurns, { assignId: true },
      );
      if (id) ids.set(c.localId, { type: PREFIX_TYPE.C, id });
      nodes.commitments += 1;
    }
    retracted += (await w.finish()).length;
  }

  // 假设：underpins 关系同时回写 underpins_decision_ids（旧读路径用）
  {
    const w = await NodeIdentityWriter.load(db, NODE_SPECS.assumptions, meetingId, S);
    for (const a of sk.assumptions) {
      const underpins = sk.relations
        .filter((r) => r.rel === 'underpins' && r.src === a.localId)
        .map((r) => ids.get(r.dst)?.id)
        .filter((x): x is string => !!x);
      const id = await w.write(
        `INSERT INTO mn_assumptions
           (meeting_id, text, evidence_grade, verification_state, underpins_decision_ids, confidence, metadata, source)
         VALUES ($1::uuid, $2, $3, $4, $5::uuid[], $6, $7::jsonb, $8)`,
        [meetingId, a.text, a.evidenceGrade, 'unverified', underpins, 0.6, meta(a.localId, { quote: a.quote ?? null, ...summaryMeta(a) }), STAGED_SOURCE],
        a.text, a.anchorTurns, { assignId: true },
      );
      if (id) ids.set(a.localId, { type: PREFIX_TYPE.A, id });
      nodes.assumptions += 1;
    }
    retracted += (await w.finish()).length;
  }

  // 开放问题（times_raised 只记本场 1 次；跨会议累计属于 Stage 3 / L3）
  {
    const w = await NodeIdentityWriter.load(db, NODE_SPECS.open_questions, meetingId, S);
    for (const q of sk.openQuestions) {
      const id = await w.write(
        `INSERT INTO mn_open_questions
           (text, category, status, times_raised, first_raised_meeting_id, last_raised_meeting_id,
            owner_person_id, owner_raw_name, metadata, source, workspace_id)
         VALUES ($1, $2, $3, $4, $5::uuid, $5::uuid, $6::uuid, $7, $8::jsonb, $9,
                 (SELECT workspace_id FROM assets WHERE id = $5::text))`,
        [q.text, q.category, q.owner?.personId ? 'assigned' : 'open', 1, meetingId,
          q.owner?.personId ?? null, q.owner?.name || null, meta(q.localId, { quote: q.quote ?? null, ...summaryMeta(q) }), STAGED_SOURCE],
        q.text, q.anchorTurns, { assignId: true },
      );
      if (id) ids.set(q.localId, { type: PREFIX_TYPE.Q, id });
      nodes.openQuestions += 1;
    }
    retracted += (await w.finish()).length;
  }

  // 风险（mention_count 只记本场 1 次）
  {
    const w = await NodeIdentityWriter.load(db, NODE_SPECS.risks, meetingId, S);
    for (const r of sk.risks) {
      const id = await w.write(
        `INSERT INTO mn_risks
           (text, severity, mention_count, heat_score, trend, action_taken, metadata, source, workspace_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8,
                 (SELECT workspace_id FROM assets WHERE id = $9::text))`,
        [r.text, r.severity, 1, SEVERITY_HEAT[r.severity] ?? 2, 'flat', false,
          meta(r.localId, {
            quote: r.quote ?? null,
            ...summaryMeta(r),
            firstRaisedMeetingId: meetingId,
            meetingIds: [meetingId],
            about: r.about.map((x) => ({ name: x.name, entityId: x.entityId })),
          }),
          STAGED_SOURCE, meetingId],
        r.text, r.anchorTurns, { assignId: true },
      );
      if (id) ids.set(r.localId, { type: PREFIX_TYPE.R, id });
      nodes.risks += 1;
    }
    retracted += (await w.finish()).length;
  }

  // 事实 / 立场 / 议程项（G6.1）：按会议整体替换
  let workspaceId = args.workspaceId;
  if (!workspaceId) {
    const r = await db.query(`SELECT workspace_id::text AS workspace_id FROM assets WHERE id = $1::text`, [meetingId]);
    workspaceId = r.rows?.[0]?.workspace_id ?? null;
  }
  await persistAgenda(db, { meetingId, workspaceId, runId, promptVersion, sk, ids, nodes });

  // 未解析人名 → 复核队列
  let unresolved = 0;
  if (args.roster?.flushUnresolved) {
    unresolved = await args.roster.flushUnresolved(deps as MeetingNotesDeps, meetingId);
  } else {
    for (const name of args.resolved.unresolvedPeople) {
      await db.query(
        `INSERT INTO mn_unresolved_mentions (meeting_id, raw_name, normalized_name, occurrences, workspace_id, match_tier)
         VALUES ($1::uuid, $2, $3, 1, $4::uuid, 'none')
         ON CONFLICT (meeting_id, normalized_name) DO NOTHING`,
        [meetingId, name, normalizeName(name) || name, args.workspaceId],
      );
      unresolved += 1;
    }
  }

  // L1 边
  const endpoint = (ref: string): { type: string; id: string } | null => {
    if (/^E:\d+$/.test(ref)) {
      const id = args.resolved.entityRefs[ref];
      return id ? { type: ENTITY_NODE_TYPE, id } : null;
    }
    return ids.get(ref) ?? null;
  };
  const rels: RelationInput[] = [];
  let dropped = 0;
  for (const r of sk.relations) {
    const src = endpoint(r.src);
    const dst = endpoint(r.dst);
    if (!src || !dst || !workspaceId) {
      dropped += 1;
      continue;
    }
    rels.push({
      workspaceId,
      srcType: src.type,
      srcId: src.id,
      dstType: dst.type,
      dstId: dst.id,
      rel: r.rel,
      layer: 'L1',
      meetingId,
      evidence: r.anchorTurns.map((turn, i) => ({ turn, ...(i === 0 && r.quote ? { quote: r.quote } : {}) })),
      createdBy: 'llm',
      status: 'active',
      runId,
      promptVersion,
    });
  }
  let relResult: ReplaceResult = { written: 0, retracted: 0, skippedHuman: 0, skippedRejected: 0 };
  if (workspaceId) {
    relResult = await replaceRelationsForSource(db, { meetingId, layer: 'L1', promptVersion, runId, relations: rels });
  }

  return { nodes, retracted, relations: { ...relResult, dropped }, unresolved, ids: Object.fromEntries(ids) };
}

// ---------- 议程项 / 事实 / 立场 ----------

const MEMBER_TYPE: Record<string, string> = { D: 'decision', C: 'commitment', A: 'assumption', Q: 'question', R: 'risk', K: 'claim', S: 'stance' };

/** 只有 UUID 形态的 run id 才写进 uuid 列（测试 / 评估脚本会传任意字符串） */
function uuidOrNull(v: string | null): string | null {
  return v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v : null;
}

async function persistAgenda(
  db: DatabaseAdapter,
  args: {
    meetingId: string;
    workspaceId: string | null;
    runId: string | null;
    promptVersion: string;
    sk: ResolvedSkeleton;
    ids: Map<string, { type: string; id: string }>;
    nodes: PersistResult['nodes'];
  },
): Promise<void> {
  const { meetingId, workspaceId, promptVersion, sk, nodes } = args;
  const runId = uuidOrNull(args.runId);
  // 重跑：本场 staged 的旧行整体删除（成员随议程项级联删除）
  await db.query(`DELETE FROM mn_agenda_items WHERE meeting_id = $1::uuid AND source = $2`, [meetingId, STAGED_SOURCE]);
  await db.query(`DELETE FROM mn_claims WHERE meeting_id = $1::uuid AND source = $2`, [meetingId, STAGED_SOURCE]);
  await db.query(`DELETE FROM mn_stances WHERE meeting_id = $1::uuid AND source = $2`, [meetingId, STAGED_SOURCE]);

  const nodeIds = new Map<string, string>();
  for (const [localId, v] of args.ids) nodeIds.set(localId, v.id);
  for (const k of sk.claims) {
    const id = randomUUID();
    await db.query(
      `INSERT INTO mn_claims (id, meeting_id, workspace_id, text, speaker_person_id, speaker_raw_name, anchor_turns, quote, source, run_id, prompt_version, origin, summary_conflict)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::uuid, $6, $7::int[], $8, $9, $10::uuid, $11, $12, $13::jsonb)`,
      [id, meetingId, workspaceId, k.text, k.speaker?.personId ?? null, k.speaker?.name || null, k.anchorTurns,
        k.quote ?? k.summaryQuote ?? null, STAGED_SOURCE, runId, promptVersion, k.origin ?? null,
        k.summaryConflict ? JSON.stringify(k.summaryConflict) : null],
    );
    nodeIds.set(k.localId, id);
    nodes.claims += 1;
  }
  for (const st of sk.stances) {
    const id = randomUUID();
    await db.query(
      `INSERT INTO mn_stances (id, meeting_id, workspace_id, person_id, raw_name, stance, text, reported, anchor_turns, quote, source, run_id, prompt_version)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9::int[], $10, $11, $12::uuid, $13)`,
      [id, meetingId, workspaceId, st.person?.personId ?? null, st.person?.name || null, st.stance, st.text, st.reported === true,
        st.anchorTurns, st.quote ?? null, STAGED_SOURCE, runId, promptVersion],
    );
    nodeIds.set(st.localId, id);
    nodes.stances += 1;
  }

  const agendaIds = new Map<string, string>();
  for (const [i, t] of sk.agendaItems.entries()) {
    const id = randomUUID();
    await db.query(
      `INSERT INTO mn_agenda_items (id, meeting_id, workspace_id, ord, title, anchor_turns, quote, source, run_id, prompt_version)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::int[], $7, $8, $9::uuid, $10)`,
      [id, meetingId, workspaceId, i + 1, t.title, t.anchorTurns, t.quote ?? null, STAGED_SOURCE, runId, promptVersion],
    );
    agendaIds.set(t.localId, id);
    nodes.agendaItems += 1;
  }
  if (agendaIds.size === 0) return;

  const groups: Array<{ topics?: string[]; localId: string }[]> = [
    sk.decisions, sk.commitments, sk.assumptions, sk.openQuestions, sk.risks, sk.claims, sk.stances,
  ];
  const agendaCol: string[] = [];
  const typeCol: string[] = [];
  const nodeCol: string[] = [];
  for (const list of groups) {
    for (const n of list) {
      const nodeId = nodeIds.get(n.localId);
      const type = MEMBER_TYPE[n.localId[0]?.toUpperCase() ?? ''];
      if (!nodeId || !type) continue;
      for (const t of n.topics ?? []) {
        const agendaId = agendaIds.get(t);
        if (!agendaId) continue;
        agendaCol.push(agendaId);
        typeCol.push(type);
        nodeCol.push(nodeId);
      }
    }
  }
  if (agendaCol.length === 0) return;
  await db.query(
    `INSERT INTO mn_agenda_members (agenda_item_id, node_type, node_id)
     SELECT * FROM unnest($1::uuid[], $2::text[], $3::uuid[])
     ON CONFLICT DO NOTHING`,
    [agendaCol, typeCol, nodeCol],
  );
}

// ---------- 回填 ----------

/**
 * 复核确认人物后，把 raw_name 命中、person_id 仍为空的行补上。
 * meetingId 与 workspaceId 至少给一个（防止全库更新）；返回更新行数。
 */
export async function backfillResolvedPerson(
  db: DatabaseAdapter,
  args: { meetingId: string | null; workspaceId: string | null; names: string[]; personId: string },
): Promise<number> {
  const names = [...new Set(args.names.map((n) => String(n ?? '').trim()).filter(Boolean))];
  if (names.length === 0 || (!args.meetingId && !args.workspaceId)) return 0;
  const params = [args.personId, names, args.meetingId, args.workspaceId];
  const targets: Array<[string, string, string, string]> = [
    ['mn_commitments', 'person_id', 'raw_name', 'meeting_id'],
    ['mn_decisions', 'proposer_person_id', 'proposer_raw_name', 'meeting_id'],
    ['mn_open_questions', 'owner_person_id', 'owner_raw_name', 'first_raised_meeting_id'],
    ['mn_stances', 'person_id', 'raw_name', 'meeting_id'],
    ['mn_claims', 'speaker_person_id', 'speaker_raw_name', 'meeting_id'],
  ];
  let total = 0;
  for (const [table, col, rawCol, meetingCol] of targets) {
    const r = await db.query(
      `UPDATE ${table}
          SET ${col} = $1::uuid, updated_at = NOW()
        WHERE ${col} IS NULL
          AND ${rawCol} = ANY($2::text[])
          AND ($3::uuid IS NULL OR ${meetingCol} = $3::uuid)
          AND ($4::uuid IS NULL OR workspace_id = $4::uuid)`,
      params,
    );
    total += (r as { rowCount?: number }).rowCount ?? 0;
  }
  return total;
}
