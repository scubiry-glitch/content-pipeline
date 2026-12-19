import { randomUUID } from 'node:crypto';
// runs/nodeIdentity.ts — L1 节点身份稳定（ADR-005 §5.1 / G0.3）
//
// 重跑同一场会议时不再「先删后插」（UUID 每次都变、based_on_ids 悬空、ON DELETE SET NULL
// 的外键被清空），而是「先匹配再写入」：
//   1. 加载本会议、同一类节点、自动来源的旧行（含已 retracted 的，便于复活）
//   2. 新节点逐条与旧行匹配：anchor_turns 有重叠时文本相似度 ≥ 0.3 即可，否则需 ≥ 0.6
//   3. 匹配上 → 带旧 id 的 upsert（ON CONFLICT (id) DO UPDATE），并复活为 active
//      没匹配上 → 普通 INSERT（新 UUID）
//   4. 本次没再出现的旧行 → node_status='retracted'（软删除，可审计）
// 人工数据（source 不在 sources 列表里）不加载、不匹配、不改动。

import type { DatabaseAdapter } from '../types.js';
import { cascadeRetractForEndpoints } from '../relations/relationStore.js';

// ---------- 文本相似度 ----------

export function normalizeNodeText(s: unknown): string {
  return String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

function bigrams(s: string): string[] {
  const chars = Array.from(s);
  if (chars.length <= 1) return chars;
  const out: string[] = [];
  for (let i = 0; i < chars.length - 1; i++) out.push(chars[i] + chars[i + 1]);
  return out;
}

/** 字符 bigram Dice 系数（中文友好）；归一化后完全相同为 1 */
export function textSimilarity(a: unknown, b: unknown): number {
  const x = normalizeNodeText(a);
  const y = normalizeNodeText(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const bx = bigrams(x);
  const by = bigrams(y);
  const counts = new Map<string, number>();
  for (const g of bx) counts.set(g, (counts.get(g) ?? 0) + 1);
  let common = 0;
  for (const g of by) {
    const c = counts.get(g) ?? 0;
    if (c > 0) {
      common += 1;
      counts.set(g, c - 1);
    }
  }
  return (2 * common) / (bx.length + by.length);
}

// ---------- anchor ----------

/** 从 LLM 条目里取证据 turn：anchorTurns / turns / sourceTurn；支持 't12' 形式 */
export function extractAnchorTurns(it: any): number[] {
  if (!it || typeof it !== 'object') return [];
  const raw: unknown[] = Array.isArray(it.anchorTurns)
    ? it.anchorTurns
    : Array.isArray(it.turns)
      ? it.turns
      : it.sourceTurn != null
        ? [it.sourceTurn]
        : [];
  const out = new Set<number>();
  for (const v of raw) {
    if (v == null || v === '') continue;
    const n = typeof v === 'number' ? v : Number(String(v).replace(/^#?t/i, ''));
    if (Number.isInteger(n) && n >= 0) out.add(n);
  }
  return Array.from(out).sort((a, b) => a - b);
}

// ---------- 匹配 ----------

export interface OldNode {
  id: string;
  text: string;
  anchorTurns?: number[] | null;
}
export interface FreshNode {
  text: string;
  anchorTurns?: number[] | null;
}

export const MATCH_THRESHOLD_TEXT = 0.6;
export const MATCH_THRESHOLD_WITH_ANCHOR = 0.3;

function anchorsOverlap(a?: number[] | null, b?: number[] | null): boolean {
  if (!a?.length || !b?.length) return false;
  const s = new Set(a);
  return b.some((x) => s.has(x));
}

// Highly similar commitments can refer to different numbered batches.
// Keep full-width digits and leading zeroes equivalent, without coercing large IDs to numbers.
export function numberedWork(text: string) {
  const matches = [...text.normalize('NFKC').replace(/\s+/gu, '').matchAll(/第(\d+)(号|批|期)(?=\p{L})/gu)];
  if (matches.length !== 1) return;
  return { unit: matches[0][2], id: matches[0][1].replace(/^0+(?=\d)/, '') };
}

/** 在未使用的旧节点里挑最佳匹配；没有达标的返回 -1 */
function pickBest(old: OldNode[], used: Set<number>, fresh: FreshNode, commitment = false): number {
  const work = commitment && numberedWork(fresh.text);
  let best = -1;
  let bestScore = -Infinity;
  for (let i = 0; i < old.length; i++) {
    if (used.has(i)) continue;
    if (work) {
      const prior = numberedWork(old[i].text);
      if (prior?.unit === work.unit && prior.id !== work.id) continue;
    }
    const sim = textSimilarity(old[i].text, fresh.text);
    const overlap = anchorsOverlap(old[i].anchorTurns, fresh.anchorTurns);
    const ok = overlap ? sim >= MATCH_THRESHOLD_WITH_ANCHOR : sim >= MATCH_THRESHOLD_TEXT;
    if (!ok) continue;
    const score = sim + (overlap ? 0.5 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

/** 逐条贪心匹配（与 NodeIdentityWriter 的写入顺序语义一致） */
export function matchNodes(
  old: OldNode[],
  fresh: FreshNode[],
): { matches: Array<string | null>; retractIds: string[] } {
  const used = new Set<number>();
  const matches = fresh.map((f) => {
    const i = pickBest(old, used, f);
    if (i < 0) return null;
    used.add(i);
    return old[i].id;
  });
  const retractIds = old.filter((_, i) => !used.has(i)).map((o) => o.id);
  return { matches, retractIds };
}

// ---------- SQL 改写 ----------

const INSERT_RE = /^(\s*INSERT\s+INTO\s+)([\w.]+)(\s*\()([^)]*)(\)\s*VALUES\s*\()/i;

/**
 * 把一条 `INSERT INTO t (cols) VALUES (...)` 改写为带 anchor_turns 的写入；
 * 给了 id 时改为按主键 upsert（沿用旧 UUID、复活 retracted，preserveColumns 不覆盖）。
 */
export function rewriteInsertWithIdentity(
  sql: string,
  params: unknown[],
  opts: { id?: string | null; anchorTurns: number[]; preserveColumns?: string[] },
): { sql: string; params: unknown[] } {
  const m = INSERT_RE.exec(sql);
  if (!m) throw new Error(`rewriteInsertWithIdentity: 无法解析 INSERT 语句: ${sql.slice(0, 80)}`);
  if (/\bON\s+CONFLICT\b|\bRETURNING\b/i.test(sql)) {
    throw new Error('rewriteInsertWithIdentity: 不支持已带 ON CONFLICT / RETURNING 的语句');
  }
  const cols = m[4].split(',').map((c) => c.trim()).filter(Boolean);
  const nextParams = [...params, opts.anchorTurns];
  const anchorRef = `$${nextParams.length}::int[]`;
  let newCols = ['anchor_turns', ...cols];
  let newVals = `${anchorRef}, `;
  if (opts.id) {
    nextParams.push(opts.id);
    newCols = ['id', ...newCols];
    newVals = `$${nextParams.length}::uuid, ${newVals}`;
  }
  let out =
    m[1] + m[2] + m[3] + newCols.join(', ') + m[5] + newVals + sql.slice(m[0].length);
  if (opts.id) {
    const preserve = new Set((opts.preserveColumns ?? []).map((c) => c.toLowerCase()));
    const sets = ['anchor_turns', ...cols]
      .filter((c) => !preserve.has(c.toLowerCase()))
      .map((c) => {
        if (m[2] === 'mn_commitments') {
          // Re-extracting the source must not reset effective terms or a reviewed transfer.
          if (['progress', 'state', 'due_at'].includes(c))
            return `${c} = CASE WHEN mn_commitments.execution_origin IS NULL THEN EXCLUDED.${c} ELSE mn_commitments.${c} END`;
          if (c === 'person_id') return `person_id = CASE WHEN EXISTS (
            SELECT FROM mn_relations r WHERE r.workspace_id=mn_commitments.workspace_id
              AND r.dst_id=mn_commitments.id AND r.dst_type='mn.commitment' AND r.src_type='human.handover'
              AND r.status='active' AND r.rel='handover' AND r.created_by='human'
          ) THEN mn_commitments.person_id ELSE EXCLUDED.person_id END`;
        }
        return `${c} = EXCLUDED.${c}`;
      });
    sets.push(`node_status = 'active'`, 'retracted_at = NULL', 'updated_at = NOW()');
    out = `${out.replace(/[\s;]+$/, '')}\n ON CONFLICT (id) DO UPDATE SET ${sets.join(', ')}`;
  }
  return { sql: out, params: nextParams };
}

// ---------- 写入器 ----------

export interface NodeTableSpec {
  table: string;
  /** mn_relations 中的节点类型（撤回时级联撤回以它为端点的边） */
  nodeType: string;
  /** 用于匹配的文本列 */
  textCol: string;
  /** 本会议过滤条件，会议 id 为 $1 */
  meetingWhere: string;
  /** upsert 时不覆盖的列（L3 派生字段等） */
  preserveColumns?: string[];
}

export const NODE_SPECS = {
  commitments: { table: 'mn_commitments', nodeType: 'mn.commitment', textCol: 'text', meetingWhere: 'meeting_id = $1::uuid' },
  decisions: {
    table: 'mn_decisions', nodeType: 'mn.decision',
    textCol: 'title',
    meetingWhere: 'meeting_id = $1::uuid',
    preserveColumns: ['based_on_ids', 'superseded_by_id'],
  },
  assumptions: { table: 'mn_assumptions', nodeType: 'mn.assumption', textCol: 'text', meetingWhere: 'meeting_id = $1::uuid' },
  open_questions: { table: 'mn_open_questions', nodeType: 'mn.question', textCol: 'text', meetingWhere: 'first_raised_meeting_id = $1::uuid' },
  risks: { table: 'mn_risks', nodeType: 'mn.risk', textCol: 'text', meetingWhere: `metadata->>'firstRaisedMeetingId' = $1::text` },
  judgments: { table: 'mn_judgments', nodeType: 'mn.judgment', textCol: 'text', meetingWhere: 'abstracted_from_meeting_id = $1::uuid' },
  counterfactuals: { table: 'mn_counterfactuals', nodeType: 'mn.counterfactual', textCol: 'rejected_path', meetingWhere: 'meeting_id = $1::uuid' },
} satisfies Record<string, NodeTableSpec>;

export class NodeIdentityWriter {
  private used = new Set<number>();

  private constructor(
    private readonly db: DatabaseAdapter,
    private readonly spec: NodeTableSpec,
    private readonly old: OldNode[],
    /** 迁移 038 未执行时退回旧的「先删后插」语义 */
    private readonly legacy: boolean,
  ) {}

  static async load(
    db: DatabaseAdapter,
    spec: NodeTableSpec,
    meetingId: string,
    sources: string[],
  ): Promise<NodeIdentityWriter> {
    try {
      const r = await db.query(
        `SELECT id, ${spec.textCol} AS text, anchor_turns
           FROM ${spec.table}
          WHERE ${spec.meetingWhere}
            AND source = ANY($2::text[])
          ORDER BY created_at ASC, id ASC`,
        [meetingId, sources],
      );
      const old = (r.rows ?? []).map((row: any) => ({
        id: String(row.id),
        text: String(row.text ?? ''),
        anchorTurns: Array.isArray(row.anchor_turns) ? row.anchor_turns.map(Number) : [],
      }));
      return new NodeIdentityWriter(db, spec, old, false);
    } catch (e: any) {
      console.warn(`[nodeIdentity] ${spec.table} 加载旧节点失败（迁移 038 未执行？），退回先删后插:`, e?.message);
      try {
        await db.query(`DELETE FROM ${spec.table} WHERE ${spec.meetingWhere} AND source = ANY($2::text[])`, [meetingId, sources]);
      } catch (e2: any) {
        console.warn(`[nodeIdentity] ${spec.table} legacy cleanup failed:`, e2?.message);
      }
      return new NodeIdentityWriter(db, spec, [], true);
    }
  }

  /** 写入一个节点；sql 必须是单行 INSERT INTO ... VALUES (...) */
  /**
   * assignId：未匹配到旧节点时由代码生成 uuid（调用方需要节点 id 写关系边时使用）。
   * 返回本次写入行的 id（匹配到旧节点 / assignId 时），否则 null。
   */
  async write(
    sql: string,
    params: unknown[],
    text: string,
    anchorTurns: number[] = [],
    opts: { assignId?: boolean } = {},
  ): Promise<string | null> {
    if (this.legacy) {
      if (!opts.assignId) {
        await this.db.query(sql, params);
        return null;
      }
      const q = rewriteInsertWithIdentity(sql, params, { id: randomUUID(), anchorTurns });
      await this.db.query(q.sql, q.params);
      return q.params[q.params.length - 1] as string;
    }
    const i = pickBest(this.old, this.used, { text, anchorTurns }, this.spec.nodeType === 'mn.commitment');
    const id = i >= 0 ? this.old[i].id : opts.assignId ? randomUUID() : null;
    if (i >= 0) this.used.add(i);
    const q = rewriteInsertWithIdentity(sql, params, {
      id,
      anchorTurns,
      preserveColumns: this.spec.preserveColumns,
    });
    await this.db.query(q.sql, q.params);
    return id;
  }

  /** 把本次没再出现的旧节点标为 retracted，返回被撤回的 id */
  async finish(): Promise<string[]> {
    if (this.legacy) return [];
    const ids = this.old.filter((_, i) => !this.used.has(i)).map((o) => o.id);
    if (ids.length === 0) return [];
    await this.db.query(
      `UPDATE ${this.spec.table} SET node_status = 'retracted', retracted_at = NOW(), updated_at = NOW()
        WHERE id = ANY($1::uuid[]) AND node_status <> 'retracted'`,
      [ids],
    );
    try {
      await cascadeRetractForEndpoints(this.db, this.spec.nodeType, ids);
    } catch (e: any) {
      // mn_relations 未迁移（040）时忽略
      console.warn(`[nodeIdentity] ${this.spec.nodeType} 级联撤回边失败:`, e?.message);
    }
    return ids;
  }
}
