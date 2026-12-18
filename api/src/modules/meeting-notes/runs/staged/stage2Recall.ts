// runs/staged/stage2Recall.ts — Stage 2 候选召回（ADR-005 §6 Stage 2「召回（代码）」/ G2.1）
//
// 召回池（SQL，每类节点一条查询）：
//   - 同一 workspace（必须满足）
//   - 所属会议 meeting_date < 本场日期，且在时间窗内（默认 180 天）；不含本场
//   - node_status = 'active'（G0.3 软删除的不召回）
//   - 已关闭承诺只按文本召回供核对。其余召回当前有效的决策、未验证的假设、未关闭的问题、已有判断、待验证的反事实
// 打分（代码）：
//   - 入选信号（至少命中一项）：人物重叠（person_id 或未解析原名）、主体重叠（about 边或文本提到
//     本场注册表主体）、文本相似度（bigram Dice）、embedding 余弦相似度（双方都有向量时）
//   - scope 只加权，不能单独让候选入选；越近的会议加分越多
//   - 按类别取 top-K，再按总上限截断；输出 H01… 短标签（类别顺序 + 类内时间升序），供 Stage 2 判定使用
//
// 说明：本地库 mn_decisions / mn_judgments 的 embedding 列目前全为空，文本相似度是主要的语义信号；
// 池中有向量时才对本场文本调用 embedding（失败不影响召回）。

import type { DatabaseAdapter, MeetingNotesDeps } from '../../types.js';
import { NODE_SPECS, textSimilarity } from '../nodeIdentity.js';
import { normalizeName } from '../../parse/nameNormalize.js';
import type { ResolveResult } from './stage15.js';
import type { Stage0Result } from './stage0.js';

import { reportEvidence } from './reportEvidence.js';
import { visibleAsset } from '../../scope/visibility.js';
export const RECALL_KINDS = ['commitment', 'decision', 'assumption', 'question', 'judgment', 'counterfactual'] as const;
export type RecallKind = typeof RECALL_KINDS[number];

export interface RecallOptions {
  /** 时间窗（天）：只召回这么多天以内的历史会议 */
  windowDays: number;
  /** 每类节点最多入选几条 */
  perKind: number;
  /** 所有类别合计上限 */
  total: number;
  /** 每类 SQL 召回池上限（按会议日期倒序） */
  poolPerKind: number;
  /** 文本相似度入选门槛 */
  minTextSim: number;
  /** embedding 余弦相似度入选门槛 */
  minEmbedSim: number;
}

export const DEFAULT_RECALL_OPTIONS: RecallOptions = {
  windowDays: 180,
  perKind: 8,
  total: 40,
  poolPerKind: 200,
  minTextSim: 0.4,
  minEmbedSim: 0.75,
};

function envNum(v: string | undefined, fallback: number, min = 0): number {
  if (v == null || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

export function recallOptionsFromEnv(env: Record<string, string | undefined> = process.env): RecallOptions {
  const d = DEFAULT_RECALL_OPTIONS;
  return {
    windowDays: envNum(env.MN_STAGED_RECALL_WINDOW_DAYS, d.windowDays, 1),
    perKind: envNum(env.MN_STAGED_RECALL_PER_KIND, d.perKind, 1),
    total: envNum(env.MN_STAGED_RECALL_TOTAL, d.total, 1),
    poolPerKind: envNum(env.MN_STAGED_RECALL_POOL, d.poolPerKind, 1),
    minTextSim: envNum(env.MN_STAGED_RECALL_MIN_TEXT_SIM, d.minTextSim),
    minEmbedSim: envNum(env.MN_STAGED_RECALL_MIN_EMBED_SIM, d.minEmbedSim),
  };
}

// ---------- 本场锚点 ----------

export interface RecallAnchor {
  meetingId: string;
  workspaceId: string;
  meetingDate: string;
  personIds: string[];
  /** 未解析人物的原名（归一化前） */
  rawNames: string[];
  entityIds: string[];
  /** 本场注册表主体的名字与别名（≥2 字），用于在候选文本里找提及 */
  entityNames: string[];
  scopeIds: string[];
  /** 本场骨架节点文本 */
  texts: string[];
  /** 纯汇报不一定产生新节点。只在本地检索发言，不把原话并入向量请求。 */
  reports?: string[];
  deliveries?: string[];
  // Local matching only. Never append the transcript to an embedding request.
  passages?: readonly {text:string}[];
  /** 与 texts 对应的向量（可选） */
  embeddings?: number[][];
}

const uniq = <T>(xs: T[]): T[] => Array.from(new Set(xs));

export function buildRecallAnchor(args: {
  meetingId: string;
  workspaceId: string;
  meetingDate: string;
  scopeIds: string[];
  resolved: Pick<ResolveResult, 'skeleton'>;
  stage0: Pick<Stage0Result, 'speakers' | 'entities'> & { turns?: {text:string}[] };
}): RecallAnchor {
  const sk = args.resolved.skeleton;
  const personIds: string[] = [];
  const rawNames: string[] = [];
  const addPerson = (r: { name?: string | null; personId?: string | null } | null | undefined) => {
    if (!r) return;
    if (r.personId) personIds.push(r.personId);
    else if (r.name && r.name.trim()) rawNames.push(r.name.trim());
  };
  sk.decisions.forEach((d: any) => addPerson(d.proposer));
  sk.commitments.forEach((c: any) => addPerson(c.owner));
  sk.openQuestions.forEach((q: any) => addPerson(q.owner));
  sk.claims.forEach((k: any) => addPerson(k.speaker));
  for (const s of args.stage0.speakers ?? []) if (s.personId) personIds.push(s.personId);

  const entityIds: string[] = [];
  const entityNames: string[] = [];
  for (const e of args.stage0.entities ?? []) {
    entityIds.push(e.id);
    for (const n of [e.name, ...(e.aliases ?? [])]) {
      const t = String(n ?? '').trim();
      if (Array.from(t).length >= 2) entityNames.push(t);
    }
  }
  for (const r of sk.risks as any[]) for (const a of r.about ?? []) if (a?.entityId) entityIds.push(a.entityId);

  const texts = [
    ...sk.decisions.map((d: any) => d.title),
    ...sk.commitments.map((c: any) => c.text),
    ...sk.assumptions.map((a: any) => a.text),
    ...sk.openQuestions.map((q: any) => q.text),
    ...sk.risks.map((r: any) => r.text),
    ...sk.claims.map((k: any) => k.text),
  ].map((t) => String(t ?? '').trim()).filter(Boolean);

  return {
    meetingId: args.meetingId,
    workspaceId: args.workspaceId,
    meetingDate: args.meetingDate,
    personIds: uniq(personIds),
    rawNames: uniq(rawNames),
    entityIds: uniq(entityIds),
    entityNames: uniq(entityNames),
    scopeIds: uniq(args.scopeIds),
    texts: uniq(texts),
    deliveries: sk.commitments.map((c) => c.text).filter(Boolean),
    passages: args.stage0.turns,
    reports: uniq((args.stage0.turns ?? [])
      .flatMap(turn => turn.text.split(/[。！？\n]/)).map(t => t.trim().slice(0, 200))
      .filter(t => t.length >= 4)).slice(0, 160),
  };
}

// ---------- 候选与打分 ----------

export interface RecallCandidate {
  kind: RecallKind;
  /** mn_relations 中的节点类型（mn.commitment …） */
  nodeType: string;
  id: string;
  text: string;
  meetingId: string;
  meetingDate: string | null;
  workspaceId?: string | null;
  personIds: string[];
  rawNames: string[];
  entityIds: string[];
  scopeIds: string[];
  embedding?: number[] | null;
  /** 判定时有用的附加字段（state / due_at / evidence_grade …） */
  ambiguous?: boolean;
  projectConflict?: boolean;
  previousAction?: string;
  extra: Record<string, unknown>;
}

export type RecallReason = 'person' | 'entity' | 'text' | 'embedding' | 'scope' | 'passage';

export interface ScoredCandidate { score: number; reasons: RecallReason[]; eligible: boolean; textSim: number; embedSim: number }

export interface SelectedCandidate extends Omit<RecallCandidate, 'embedding'> {
  evidenceTurns?: number[];
  evidenceWindows?: {n:number;offset:number}[];
  label: string;
  score: number;
  reasons: RecallReason[];
}

/** 同类候选文本相似度达到此值视为重复 */
export const DUP_TEXT_SIM = 0.9;

const W = { person: 0.4, entity: 0.3, text: 0.4, embedding: 0.4, scope: 0.2, recency: 0.1 };
const DAY_MS = 86_400_000;

const nameKey = (s: string) => (normalizeName(s) || s).toLowerCase().replace(/\s+/g, '');

function cosine(a: number[], b: number[]): number {
  if (!a?.length || a.length !== b?.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

function ts(d: string | null | undefined): number {
  const t = d ? new Date(d).getTime() : NaN;
  return Number.isFinite(t) ? t : NaN;
}

export function scoreCandidate(anchor: RecallAnchor, c: RecallCandidate, opts: RecallOptions): ScoredCandidate {
  const none: ScoredCandidate = { score: 0, reasons: [], eligible: false, textSim: 0, embedSim: 0 };
  // 防御：SQL 已过滤，这里再兜一次（不早于本场 / 本场自身 / 跨 workspace 一律不入选）
  const at = ts(anchor.meetingDate);
  const ct = ts(c.meetingDate);
  if (c.meetingId === anchor.meetingId) return none;
  if (c.workspaceId && c.workspaceId !== anchor.workspaceId) return none;
  if (!Number.isFinite(ct) || !Number.isFinite(at) || ct >= at) return none;

  const reasons: RecallReason[] = [];
  let score = 0;

  const persons = new Set(anchor.personIds);
  const raw = new Set(anchor.rawNames.map(nameKey));
  if (c.personIds.some((p) => persons.has(p)) || c.rawNames.some((n) => n && raw.has(nameKey(n)))) {
    reasons.push('person');
    score += W.person;
  }

  const ents = new Set(anchor.entityIds);
  if (c.entityIds.some((e) => ents.has(e)) || anchor.entityNames.some((n) => c.text.includes(n))) {
    reasons.push('entity');
    score += W.entity;
  }

  let textSim = 0;
  const localTexts = c.kind === 'commitment' && anchor.reports?.length
    ? [...anchor.texts, ...anchor.reports] : anchor.texts;
  for (const t of localTexts) {
    const s = textSimilarity(c.text, t);
    if (s > textSim) textSim = s;
    if (textSim >= 1) break;
  }
  if (textSim >= opts.minTextSim) reasons.push('text');
  score += W.text * textSim;

  let embedSim = 0;
  if (c.embedding?.length && anchor.embeddings?.length) {
    for (const v of anchor.embeddings) embedSim = Math.max(embedSim, cosine(c.embedding, v));
    if (embedSim >= opts.minEmbedSim) reasons.push('embedding');
    score += W.embedding * Math.max(0, embedSim);
  }

  const closed = c.kind === 'commitment' && ['done','cancelled','canceled'].includes(String(c.extra.state));
  const eligible = reasons.length > 0 && (!closed || reasons.includes('text'));

  const scopes = new Set(anchor.scopeIds);
  if (c.scopeIds.some((s) => scopes.has(s))) {
    reasons.push('scope');
    score += W.scope;
  }

  const ageDays = (at - ct) / DAY_MS;
  score += W.recency * Math.max(0, 1 - ageDays / Math.max(1, opts.windowDays));

  return { score: Math.round(score * 1000) / 1000, reasons, eligible, textSim, embedSim };
}

export function selectCandidates(anchor: RecallAnchor, pool: RecallCandidate[], opts: RecallOptions): SelectedCandidate[] {
  const at = ts(anchor.meetingDate);
  const visible = pool.filter(c => {
    const age = at - ts(c.meetingDate);
    return c.meetingId !== anchor.meetingId && (!c.workspaceId || c.workspaceId === anchor.workspaceId)
      && age > 0 && age <= opts.windowDays * DAY_MS;
  });
  const scoredPool = visible.map((c) => ({ c, s: scoreCandidate(anchor, c, opts) }));
  const matches = reportEvidence(anchor.passages ?? [], visible.filter(c => c.kind === 'commitment'));
  for (const { c, s } of scoredPool) {
    const match = c.kind === 'commitment' && matches.get(c.id);
    if (!match || (!s.eligible && (c.projectConflict || ['done','cancelled','canceled'].includes(String(c.extra.state))))) continue;
    s.eligible = true;
    s.reasons.push('passage');
    s.score += 0.6 * match.strength;
  }
  const scored = scoredPool.filter((x) => x.s.eligible);

  // 同一节点只保留一次
  const seen = new Set<string>();
  const dedup = scored.filter((x) => {
    const k = `${x.c.nodeType}|${x.c.id}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  const byScore = (a: typeof dedup[number], b: typeof dedup[number]) =>
    b.s.score - a.s.score || ts(b.c.meetingDate) - ts(a.c.meetingDate);

  // 同类近乎重复的文本（同一事项被多个来源 / 多场会议各抽一次）只保留分数高的一条
  let picked: typeof dedup = [];
  for (const kind of RECALL_KINDS) {
    const kept: typeof dedup = [];
    for (const x of dedup.filter((y) => y.c.kind === kind).sort(byScore)) {
      if (kept.some((k) => textSimilarity(k.c.text, x.c.text) >= DUP_TEXT_SIM)) continue;
      kept.push(x);
      if (kept.length >= opts.perKind) break;
    }
    picked.push(...kept);
  }
  if (picked.length > opts.total) picked = [...picked].sort(byScore).slice(0, opts.total);

  picked.sort(
    (a, b) =>
      RECALL_KINDS.indexOf(a.c.kind) - RECALL_KINDS.indexOf(b.c.kind) ||
      ts(a.c.meetingDate) - ts(b.c.meetingDate) ||
      a.c.id.localeCompare(b.c.id),
  );

  return picked.map((x, i) => {
    const { embedding: _e, ...rest } = x.c;
    const match = x.c.kind === 'commitment' && matches.get(x.c.id);
    if (match && match.ambiguous) rest.ambiguous = true;
    // The prompt budget must not make two possible deliveries appear unique.
    if (x.c.kind === 'commitment' && dedup.some(({c}) => c.kind === x.c.kind && c.id !== x.c.id &&
      textSimilarity(x.c.text,c.text) >= DUP_TEXT_SIM)) rest.ambiguous = true;
    return {
      ...rest,
      ...(match ? { evidenceTurns: match.turns, evidenceWindows: match.windows } : {}),
      label: `H${String(i + 1).padStart(2, '0')}`,
      score: x.s.score,
      reasons: x.s.reasons,
    };
  });
}

// ---------- SQL 召回池 ----------

interface KindSpec {
  table: string;
  nodeType: string;
  text: string;
  meetingId: string;
  person: string;
  raw: string | null;
  scope: string | null;
  embedding: boolean;
  open: string;
  extra: string;
}

export const KIND_SPECS: Readonly<Record<RecallKind, Readonly<KindSpec>>> = {
  commitment: {
    table: 'mn_commitments', nodeType: NODE_SPECS.commitments.nodeType,
    text: 'n.text', meetingId: 'n.meeting_id', person: 'n.person_id', raw: 'n.raw_name', scope: null, embedding: false,
    open: `n.retracted_at IS NULL AND n.confidentiality IN ('public','internal')`,
    extra: `jsonb_build_object('state', n.state, 'dueAt', n.due_at, 'progress', n.progress)`,
  },
  decision: {
    table: 'mn_decisions', nodeType: NODE_SPECS.decisions.nodeType,
    text: 'n.title', meetingId: 'n.meeting_id', person: 'n.proposer_person_id', raw: 'n.proposer_raw_name', scope: 'n.scope_id', embedding: true,
    open: `n.is_current IS NOT FALSE AND n.superseded_by_id IS NULL`,
    extra: `jsonb_build_object('rationale', left(n.rationale, 300))`,
  },
  assumption: {
    table: 'mn_assumptions', nodeType: NODE_SPECS.assumptions.nodeType,
    text: 'n.text', meetingId: 'n.meeting_id', person: 'n.verifier_person_id', raw: null, scope: 'n.scope_id', embedding: false,
    open: `COALESCE(n.verification_state, 'unverified') NOT IN ('confirmed', 'falsified', 'refuted', 'invalidated')`,
    extra: `jsonb_build_object('evidenceGrade', n.evidence_grade, 'verificationState', n.verification_state)`,
  },
  question: {
    table: 'mn_open_questions', nodeType: NODE_SPECS.open_questions.nodeType,
    text: 'n.text', meetingId: 'COALESCE(n.last_raised_meeting_id, n.first_raised_meeting_id)',
    person: 'n.owner_person_id', raw: 'n.owner_raw_name', scope: 'n.scope_id', embedding: false,
    open: `COALESCE(n.status, 'open') NOT IN ('resolved', 'closed')`,
    extra: `jsonb_build_object('status', n.status, 'category', n.category, 'timesRaised', n.times_raised)`,
  },
  judgment: {
    table: 'mn_judgments', nodeType: NODE_SPECS.judgments.nodeType,
    text: 'n.text', meetingId: 'n.abstracted_from_meeting_id', person: 'n.author_person_id', raw: null, scope: null, embedding: true,
    open: `TRUE`,
    extra: `jsonb_build_object('domain', n.domain, 'reuseCount', n.reuse_count)`,
  },
  counterfactual: {
    table: 'mn_counterfactuals', nodeType: NODE_SPECS.counterfactuals.nodeType,
    text: 'n.rejected_path', meetingId: 'n.meeting_id', person: 'n.rejected_by_person_id', raw: null, scope: null, embedding: false,
    open: `COALESCE(n.current_validity, 'unclear') NOT IN ('validated', 'invalidated', 'valid', 'invalid')`,
    extra: `jsonb_build_object('currentValidity', n.current_validity, 'nextCheckAt', n.next_validity_check_at, ` +
      `'rejectedAtDecisionId', n.rejected_at_decision_id)`,
  },
};

export function buildPoolSql(kind: RecallKind): string {
  const s = KIND_SPECS[kind];
  return `SELECT n.id::text AS id,
       ${s.text} AS text,
       m.id AS meeting_id,
       m.meeting_date,
       ${s.person}::text AS person_id,
       ${s.raw ?? 'NULL::text'} AS raw_name,
       ${s.scope ? `${s.scope}::text` : 'NULL::text'} AS node_scope_id,
       ${s.embedding ? 'n.embedding::text' : 'NULL::text'} AS embedding,
       ${s.extra} AS extra,
       ${kind === 'commitment' ? `EXISTS (
         SELECT 1 FROM mn_scope_members b JOIN mn_scopes p ON p.workspace_id=n.workspace_id AND p.id=b.scope_id
         WHERE b.workspace_id=n.workspace_id AND b.meeting_id::text IN (m.id,$4::text)
         AND p.kind='project' AND p.status='active'
         HAVING count(DISTINCT p.id)>1 OR count(DISTINCT b.meeting_id)=1
       ) AS project_conflict,
       (SELECT r.rel FROM mn_relations r WHERE r.workspace_id=n.workspace_id AND r.dst_type='mn.commitment'
         AND r.dst_id=n.id AND r.src_type='mn.meeting' AND r.src_id::text=$4 AND r.status='active'
         AND r.rel IN ('completes','cancels','progresses')
         AND NOT EXISTS(SELECT FROM mn_scope_members b JOIN mn_scopes p ON p.workspace_id=n.workspace_id AND p.id=b.scope_id
           WHERE b.workspace_id=n.workspace_id AND b.meeting_id::text IN (m.id,$4::text) AND p.kind='project' AND p.status='active'
           GROUP BY b.workspace_id HAVING count(DISTINCT p.id)>1 OR (count(DISTINCT b.meeting_id)=1 AND min(b.bound_at)<=r.created_at))
         ORDER BY r.created_at DESC,r.id LIMIT 1) AS previous_action,` : ''}
       ARRAY(SELECT DISTINCT sm.scope_id::text FROM mn_scope_members sm WHERE sm.workspace_id=n.workspace_id AND sm.meeting_id::text = m.id) AS scope_ids,
       ARRAY(SELECT DISTINCT r.dst_id::text FROM mn_relations r
              WHERE r.workspace_id=n.workspace_id AND r.src_id = n.id AND r.rel = 'about' AND r.status = 'active') AS entity_ids
  FROM ${s.table} n
  JOIN v_mn_meeting m ON m.workspace_id=n.workspace_id AND m.id = (${s.meetingId})::text
  JOIN assets a ON a.workspace_id=$1 AND a.id=m.id AND ${visibleAsset('a')}
 WHERE n.workspace_id = $1::uuid
   AND m.meeting_date < $2::timestamptz
   AND m.meeting_date >= $2::timestamptz - make_interval(days => $3::int)
   AND m.id <> $4::text
   AND COALESCE(n.node_status, 'active') = 'active'
   AND ${s.open}
   AND length(COALESCE(${s.text}, '')) > 0
 ORDER BY ${s.table === 'mn_commitments' ? "n.state IN ('done','cancelled','canceled')," : ''} m.meeting_date DESC, n.id
 LIMIT $5`;
}

function parseVector(v: unknown): number[] | null {
  if (Array.isArray(v)) return v.map(Number);
  if (typeof v !== 'string' || !v.trim()) return null;
  try {
    const arr = JSON.parse(v);
    return Array.isArray(arr) && arr.every((x) => typeof x === 'number') ? arr : null;
  } catch {
    return null;
  }
}

function isoOrNull(d: unknown): string | null {
  if (d == null) return null;
  const t = new Date(d as string).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => x != null).map(String) : []);

export async function loadRecallPool(
  db: DatabaseAdapter,
  anchor: RecallAnchor,
  opts: RecallOptions,
  errors: string[] = [],
): Promise<RecallCandidate[]> {
  const params = [anchor.workspaceId, anchor.meetingDate, Math.round(opts.windowDays), anchor.meetingId, Math.round(opts.poolPerKind)];
  const out: RecallCandidate[] = [];
  for (const kind of RECALL_KINDS) {
    const spec = KIND_SPECS[kind];
    try {
      const r = await db.query(buildPoolSql(kind), params);
      for (const row of r.rows ?? []) {
        out.push({
          kind,
          nodeType: spec.nodeType,
          id: String(row.id),
          text: String(row.text ?? ''),
          meetingId: String(row.meeting_id ?? ''),
          meetingDate: isoOrNull(row.meeting_date),
          workspaceId: anchor.workspaceId,
          personIds: row.person_id ? [String(row.person_id)] : [],
          rawNames: row.raw_name ? [String(row.raw_name)] : [],
          entityIds: uniq(strArr(row.entity_ids)),
          scopeIds: uniq([...strArr(row.scope_ids), ...(row.node_scope_id ? [String(row.node_scope_id)] : [])]),
          embedding: parseVector(row.embedding),
          ...(row.project_conflict ? {projectConflict:true} : {}),
          ...(row.previous_action ? {previousAction:row.previous_action} : {}),
          extra: row.extra && typeof row.extra === 'object' ? row.extra : {},
        });
      }
    } catch (e) {
      errors.push(`${kind}: ${(e as Error).message}`);
    }
  }
  return out;
}

// ---------- 入口 ----------

export interface RecallResult {
  anchor: RecallAnchor;
  candidates: SelectedCandidate[];
  /** 非空表示没有召回（原因） */
  skipped: string | null;
  stats: {
    pool: Record<RecallKind, number>;
    selected: Record<RecallKind, number>;
    errors: string[];
    options: RecallOptions;
  };
}

const zeroCounts = (): Record<RecallKind, number> =>
  Object.fromEntries(RECALL_KINDS.map((k) => [k, 0])) as Record<RecallKind, number>;

const MAX_EMBED_TEXTS = 50;

export async function recallCandidates(
  deps: Pick<MeetingNotesDeps, 'db'> & Partial<Pick<MeetingNotesDeps, 'embedding'>>,
  args: {
    meetingId: string;
    resolved: Pick<ResolveResult, 'skeleton'>;
    stage0: Pick<Stage0Result, 'speakers' | 'entities'> & { turns?: {text:string}[] };
    options?: Partial<RecallOptions>;
  },
): Promise<RecallResult> {
  const opts: RecallOptions = { ...recallOptionsFromEnv(), ...(args.options ?? {}) };
  const stats = { pool: zeroCounts(), selected: zeroCounts(), errors: [] as string[], options: opts };

  const cur = await deps.db.query(
    `SELECT meeting_date, workspace_id FROM v_mn_meeting WHERE id = $1::text`,
    [args.meetingId],
  );
  const meetingDate = isoOrNull(cur.rows?.[0]?.meeting_date);
  const workspaceId = cur.rows?.[0]?.workspace_id ? String(cur.rows[0].workspace_id) : null;

  let scopeIds: string[] = [];
  if (meetingDate && workspaceId) {
    try {
      const sc = await deps.db.query(
        `SELECT DISTINCT scope_id FROM mn_scope_members WHERE meeting_id = $1::uuid AND workspace_id=$2`,
        [args.meetingId, workspaceId],
      );
      scopeIds = (sc.rows ?? []).map((r: any) => String(r.scope_id)).filter(Boolean);
    } catch (e) {
      stats.errors.push(`scope: ${(e as Error).message}`);
    }
  }

  const anchor = buildRecallAnchor({
    meetingId: args.meetingId,
    workspaceId: workspaceId ?? '',
    meetingDate: meetingDate ?? '',
    scopeIds,
    resolved: args.resolved,
    stage0: args.stage0,
  });

  if (!workspaceId) return { anchor, candidates: [], skipped: 'no workspace_id', stats };
  if (!meetingDate) return { anchor, candidates: [], skipped: 'no meeting_date', stats };

  const pool = await loadRecallPool(deps.db, anchor, opts, stats.errors);
  for (const c of pool) stats.pool[c.kind] += 1;

  if (deps.embedding && anchor.texts.length > 0 && pool.some((c) => c.embedding?.length)) {
    try {
      const vecs = await deps.embedding.embedBatch(anchor.texts.slice(0, MAX_EMBED_TEXTS));
      anchor.embeddings = (vecs ?? []).filter((v) => Array.isArray(v) && v.length > 0);
    } catch (e) {
      stats.errors.push(`embedding: ${(e as Error).message}`);
    }
  }

  const candidates = selectCandidates(anchor, pool, opts);
  for (const c of candidates) stats.selected[c.kind] += 1;
  return { anchor, candidates, skipped: null, stats };
}
