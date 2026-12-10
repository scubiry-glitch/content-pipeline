// question-dedupe/store.ts — DB 访问层：装载数据、事务内执行、按批次回滚、引用迁移
// 与 runs/nodeIdentity.ts 的软删口径一致：node_status='retracted', retracted_at=NOW(), updated_at=NOW()
// 回滚自包含：被撤回行的 metadata.dedupeBackup 存原始状态；引用迁移记录在 metadata.dedupeRefsMoved。
import { getClient, query as dbQuery } from '../../../db/connection.js';
import type { QueryResultRow } from 'pg';
import { collapseExact, type MeetingPlan, type QRow, type ManualRef } from './group.js';

type PoolClient = Awaited<ReturnType<typeof getClient>>;
/** 单句查询（惰性建池）；事务另取 getClient。 */
async function q<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]) {
  return dbQuery<T>(text, params as never[]);
}

export interface MeetingLoad {
  meetingId: string;
  workspaceId: string;
  meetingTitle: string;
  rows: QRow[];
  manualRefs: ManualRef[];
}

export async function loadMeetings(opts: {
  meetingPrefixes?: string[];
  topN?: number;
  minRows?: number;
}): Promise<MeetingLoad[]> {
  const { rows } = await q(
    `WITH agg AS (
       SELECT q.first_raised_meeting_id AS mid, count(*) AS n
       FROM mn_open_questions q
       WHERE q.node_status='active' AND q.source='llm_extracted' AND q.first_raised_meeting_id IS NOT NULL
       GROUP BY 1
     )
     SELECT m.id::text AS mid, m.workspace_id::text AS wid, coalesce(m.title,'') AS title, agg.n
     FROM agg JOIN v_mn_meeting m ON m.id::text = agg.mid::text
     WHERE ($1::text IS NULL OR m.id::text LIKE ANY($2::text[]))
     ORDER BY agg.n DESC LIMIT $3::int`,
    [opts.meetingPrefixes?.length ? 1 : null,
      opts.meetingPrefixes?.length ? opts.meetingPrefixes.map((p) => (p.includes('%') ? p : p + '%')) : ['%'],
      opts.topN ?? 20],
  );
  const loads: MeetingLoad[] = [];
  for (const r of rows) {
    if (opts.minRows && r.n < opts.minRows) break;
    const r1 = await q(
      `SELECT id::text, text, created_at, source, workspace_id::text
       FROM mn_open_questions
       WHERE node_status='active' AND source='llm_extracted' AND first_raised_meeting_id=$1::uuid
       ORDER BY created_at`,
      [r.mid],
    );
    const manual = await q(
      `SELECT id::text, text FROM mn_open_questions
       WHERE node_status='active' AND source='manual_import'
         AND (first_raised_meeting_id=$1::uuid OR metadata->'raised_meeting_ids' ? $1::text)
       ORDER BY created_at`,
      [r.mid],
    );
    loads.push({
      meetingId: r.mid,
      workspaceId: r.wid,
      meetingTitle: r.title,
      rows: r1.rows.map((x) => ({ id: x.id, text: x.text, createdAt: new Date(x.created_at).toISOString(), source: x.source })),
      manualRefs: manual.rows.map((x) => ({ id: x.id, text: x.text })),
    });
  }
  return loads;
}

/** 引用面统计（dry-run 报告用）：将被影响的行数 */
export async function loadRefCounts(rowIds: string[]): Promise<{ relations: number; members: number }> {
  if (!rowIds.length) return { relations: 0, members: 0 };
  const rel = await q(
    `SELECT count(*)::int n FROM mn_relations
     WHERE ((src_type='mn.question' AND src_id=ANY($1::uuid[])) OR (dst_type='mn.question' AND dst_id=ANY($1::uuid[])))
       AND status IN ('active','proposed')`,
    [rowIds],
  );
  const mem = await q(
    `SELECT count(*)::int n FROM content_storyline_members WHERE source_kind='meeting_question' AND source_id=ANY($1::text[])`,
    [rowIds],
  );
  return { relations: rel.rows[0]?.n ?? 0, members: mem.rows[0]?.n ?? 0 };
}

interface RefMove {
  table: 'mn_relations' | 'content_storyline_members';
  id: string;
  action: 'retarget' | 'retract_edge' | 'member_retarget' | 'member_delete';
  from: Record<string, unknown>;
  to?: Record<string, unknown>;
}

const DEDUPE_META_KEYS = ['dedupeInto', 'dedupeRun', 'dedupeBackup', 'dedupeRefsMoved'] as const;

export interface ApplyResult {
  meetingId: string;
  retracted: number;
  refsMoved: number;
  refsRetracted: number;
  membersMoved: number;
  membersDeleted: number;
}

/** 单场会议事务执行。plan.semanticGroups 置信度过滤已在 planMeeting 完成。 */
export async function applyMeetingPlan(plan: MeetingPlan, batchId: string): Promise<ApplyResult> {
  const client = await getClient();
  try {
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    const allRowIds = [...new Set(plan.semanticGroups.flatMap((g) => g.rowIds))];
    // 行级锁 + 状态复核（live API 可能已改动）
    const lock = await client.query(
      `SELECT id::text, node_status, source FROM mn_open_questions WHERE id=ANY($1::uuid[]) FOR UPDATE`,
      [allRowIds],
    );
    const active = new Set(
      lock.rows.filter((r) => r.node_status === 'active' && r.source === 'llm_extracted').map((r) => r.id),
    );
    const result: ApplyResult = {
      meetingId: plan.meetingId, retracted: 0, refsMoved: 0, refsRetracted: 0, membersMoved: 0, membersDeleted: 0,
    };
    const keeperLockedOut = new Set<string>(); // 被前一个组撤回的行不能当后续组的 keeper
    for (const g of plan.semanticGroups) {
      const keeper = g.keeperRowId;
      const dups = g.retractRowIds.filter((id) => active.has(id) && !keeperLockedOut.has(id));
      if (!active.has(keeper) || keeperLockedOut.has(keeper) || dups.length === 0) continue;
      for (const dup of dups) {
        const refs = await migrateRefs(client, dup, keeper, batchId);
        await retractRow(client, dup, keeper, batchId, refs);
        result.retracted += 1;
        keeperLockedOut.add(dup);
        result.refsMoved += refs.filter((r) => r.action === 'retarget' || r.action === 'member_retarget').length;
        result.refsRetracted += refs.filter((r) => r.action === 'retract_edge').length;
        result.membersMoved += refs.filter((r) => r.action === 'member_retarget').length;
        result.membersDeleted += refs.filter((r) => r.action === 'member_delete').length;
      }
    }
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** 把 dup 的引用迁到 keeper；冲突/自环按记录处理，全部写进 refs 供回滚。 */
async function migrateRefs(client: PoolClient, dup: string, keeper: string, batchId: string): Promise<RefMove[]> {
  const moves: RefMove[] = [];
  // 1) mn_relations：dst 端（resolve/block 指向 dup）
  const dstEdges = await client.query(
    `SELECT id::text, src_type, src_id::text, dst_type, rel, meeting_id::text, status, created_by
     FROM mn_relations WHERE dst_type='mn.question' AND dst_id=$1::uuid AND status IN ('active','proposed') FOR UPDATE`,
    [dup],
  );
  for (const e of dstEdges.rows) {
    const conflict = await client.query(
      `SELECT 1 FROM mn_relations WHERE src_type=$1 AND src_id=$2::uuid AND dst_type='mn.question' AND dst_id=$3::uuid
        AND rel=$4 AND COALESCE(meeting_id::text,'')=COALESCE($5,'') AND id<>$6::uuid AND status IN ('active','proposed') LIMIT 1`,
      [e.src_type, e.src_id, keeper, e.rel, e.meeting_id, e.id],
    );
    if (conflict.rowCount) {
      await client.query(`UPDATE mn_relations SET status='retracted', updated_at=NOW() WHERE id=$1::uuid`, [e.id]);
      moves.push({ table: 'mn_relations', id: e.id, action: 'retract_edge', from: { status: e.status } });
    } else {
      await client.query(
        `UPDATE mn_relations SET dst_id=$2::uuid, updated_at=NOW() WHERE id=$1::uuid`,
        [e.id, keeper],
      );
      moves.push({ table: 'mn_relations', id: e.id, action: 'retarget', from: { dst_id: dup }, to: { dst_id: keeper } });
    }
  }
  // 2) mn_relations：src 端（dup blocks/chronic/same_as → 他人）。两端同组（dup→keeper 直连）时撤边而非自环。
  const srcEdges = await client.query(
    `SELECT id::text, dst_type, dst_id::text, rel, meeting_id::text, status, created_by
     FROM mn_relations WHERE src_type='mn.question' AND src_id=$1::uuid AND status IN ('active','proposed') FOR UPDATE`,
    [dup],
  );
  for (const e of srcEdges.rows) {
    if (e.dst_type === 'mn.question' && e.dst_id === keeper) {
      await client.query(`UPDATE mn_relations SET status='retracted', updated_at=NOW() WHERE id=$1::uuid`, [e.id]);
      moves.push({ table: 'mn_relations', id: e.id, action: 'retract_edge', from: { status: e.status } });
      continue;
    }
    const conflict = await client.query(
      `SELECT 1 FROM mn_relations WHERE src_type='mn.question' AND src_id=$2::uuid AND dst_type=$3 AND dst_id=$4::uuid
        AND rel=$5 AND COALESCE(meeting_id::text,'')=COALESCE($6,'') AND id<>$1::uuid AND status IN ('active','proposed') LIMIT 1`,
      [e.id, keeper, e.dst_type, e.dst_id, e.rel, e.meeting_id],
    );
    if (conflict.rowCount) {
      await client.query(`UPDATE mn_relations SET status='retracted', updated_at=NOW() WHERE id=$1::uuid`, [e.id]);
      moves.push({ table: 'mn_relations', id: e.id, action: 'retract_edge', from: { status: e.status } });
    } else {
      await client.query(`UPDATE mn_relations SET src_id=$2::uuid, updated_at=NOW() WHERE id=$1::uuid`, [e.id, keeper]);
      moves.push({ table: 'mn_relations', id: e.id, action: 'retarget', from: { src_id: dup }, to: { src_id: keeper } });
    }
  }
  // 3) 故事线成员（实时投影层缓存；0 pin 的现状下仍安全迁移）
  const members = await client.query(
    `SELECT id::text, storyline_id::text, role, coalesce(decision_id,'') AS decision_id, ordinal, at, event, pinned
     FROM content_storyline_members WHERE source_kind='meeting_question' AND source_id=$1 FOR UPDATE`,
    [dup],
  );
  for (const m of members.rows) {
    const exists = await client.query(
      `SELECT 1 FROM content_storyline_members
       WHERE storyline_id=$1::uuid AND source_kind='meeting_question' AND source_id=$2
         AND role=$3 AND COALESCE(decision_id,'')=COALESCE($4,'') AND id<>$5::uuid LIMIT 1`,
      [m.storyline_id, keeper, m.role, m.decision_id, m.id],
    );
    if (exists.rowCount) {
      await client.query(`DELETE FROM content_storyline_members WHERE id=$1::uuid`, [m.id]);
      moves.push({ table: 'content_storyline_members', id: m.id, action: 'member_delete', from: { ...m, source_id: dup } });
    } else {
      await client.query(`UPDATE content_storyline_members SET source_id=$2 WHERE id=$1::uuid`, [m.id, keeper]);
      moves.push({ table: 'content_storyline_members', id: m.id, action: 'member_retarget', from: { source_id: dup }, to: { source_id: keeper } });
    }
  }
  return moves;
}

/** 软删 + 备份元数据写入（口径同 nodeIdentity.finish）。目标行是 dup：标记、备份、并集都写在被撤回行上。 */
async function retractRow(client: PoolClient, dup: string, keeper: string, batchId: string, refs: RefMove[]) {
  const cur = await client.query(
    `SELECT text, created_at, metadata, times_raised, last_raised_meeting_id::text, first_raised_meeting_id::text, status
     FROM mn_open_questions WHERE id=$1::uuid FOR UPDATE`,
    [dup],
  );
  const row = cur.rows[0];
  const backup = {
    text: row.text,
    createdAt: new Date(row.created_at).toISOString(),
    metadata: row.metadata ?? {},
    timesRaised: row.times_raised,
    lastRaisedMeetingId: row.last_raised_meeting_id,
    firstRaisedMeetingId: row.first_raised_meeting_id,
    status: row.status,
  };
  // ① keeper：并入 dup 的 raised_meeting_ids（跨会议再提出信息不丢）、重算 times_raised、
  //    记录 dedupe_merged_raised（rollback 清理 keeper 聚合的依据）
  await client.query(
    `UPDATE mn_open_questions SET
       metadata = jsonb_set(
         metadata || $2::jsonb,
         '{raised_meeting_ids}',
         (SELECT COALESCE(jsonb_agg(DISTINCT e), '[]'::jsonb) FROM jsonb_array_elements(
            COALESCE(metadata->'raised_meeting_ids','[]'::jsonb) || COALESCE($3::jsonb,'[]'::jsonb)) e)
       ),
       times_raised = (SELECT count(DISTINCT e) FROM jsonb_array_elements(
            COALESCE(metadata->'raised_meeting_ids','[]'::jsonb) || COALESCE($3::jsonb,'[]'::jsonb)) e),
       updated_at = NOW()
     WHERE id=$1::uuid`,
    [
      keeper,
      JSON.stringify({
        dedupe_merged_raised: {
          from: dup,
          raisedMeetingIds: backup.metadata?.raised_meeting_ids ?? [],
          lastRaisedMeetingId: backup.lastRaisedMeetingId,
        },
      }),
      JSON.stringify(backup.metadata?.raised_meeting_ids ?? []),
    ],
  );
  // ② dup：软删标记 + 自包含回滚载体（原状态备份、引用迁移明细），全写在被撤回行上
  await client.query(
    `UPDATE mn_open_questions SET
       metadata = (metadata || $2::jsonb),
       updated_at = NOW()
     WHERE id=$1::uuid`,
    [
      dup,
      JSON.stringify({ dedupeRun: batchId, dedupeInto: keeper, dedupeBackup: backup, dedupeRefsMoved: refs }),
    ],
  );
  await client.query(
    `UPDATE mn_open_questions SET node_status='retracted', retracted_at=NOW(), updated_at=NOW() WHERE id=$1::uuid`,
    [dup],
  );
}

export interface RollbackResult {
  restored: number;
  refsRestored: number;
  membersRestored: number;
  keeperMetaCleaned: number;
}

/** 按批次回滚：恢复行状态、引用指回、删除合并进 keeper 的聚合信息。 */
export async function rollbackBatch(batchId: string): Promise<RollbackResult> {
  const client = await getClient();
  const out: RollbackResult = { restored: 0, refsRestored: 0, membersRestored: 0, keeperMetaCleaned: 0 };
  try {
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    const rows = await client.query(
      `SELECT id::text, metadata FROM mn_open_questions WHERE metadata->>'dedupeRun'=$1 FOR UPDATE`,
      [batchId],
    );
    // keeper 聚合残留清理必须在恢复 dup 之前：恢复会抹掉 dup 的 dedupeRun，清理 CTE 的 EXISTS 就找不到它们了
    const cleaned = await client.query(
      `WITH targets AS (
         SELECT k.id, k.metadata
         FROM mn_open_questions k
         WHERE k.metadata ? 'dedupe_merged_raised'
           AND EXISTS (SELECT 1 FROM mn_open_questions d WHERE d.id::text = k.metadata->'dedupe_merged_raised'->>'from'
                       AND d.metadata->>'dedupeRun'=$1)
       )
       UPDATE mn_open_questions k SET
         metadata = jsonb_set(
           k.metadata - 'dedupe_merged_raised',
           '{raised_meeting_ids}',
           (SELECT COALESCE(jsonb_agg(DISTINCT e), '[]'::jsonb) FROM jsonb_array_elements(COALESCE(t.metadata->'raised_meeting_ids','[]'::jsonb)) e
            WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(t.metadata->'dedupe_merged_raised'->'raisedMeetingIds','[]'::jsonb)) d WHERE d.value = e.value))),
         updated_at = NOW()
       FROM targets t WHERE k.id = t.id RETURNING 1`,
      [batchId],
    );
    out.keeperMetaCleaned = cleaned.rowCount ?? 0;
    for (const r of rows.rows) {
      const meta = r.metadata ?? {};
      const backup = meta.dedupeBackup ?? {};
      const refs: RefMove[] = Array.isArray(meta.dedupeRefsMoved) ? meta.dedupeRefsMoved : [];
      for (const mv of refs) {
        if (mv.table === 'mn_relations') {
          if (mv.action === 'retract_edge') {
            await client.query(`UPDATE mn_relations SET status=$2, updated_at=NOW() WHERE id=$1::uuid AND status='retracted'`, [mv.id, mv.from?.status ?? 'active']);
          } else if (mv.action === 'retarget') {
            const set = mv.from?.dst_id ? 'dst_id=$2::uuid' : 'src_id=$2::uuid';
            await client.query(`UPDATE mn_relations SET ${set}, updated_at=NOW() WHERE id=$1::uuid`, [mv.id, mv.from?.dst_id ?? mv.from?.src_id]);
          }
          out.refsRestored += 1;
        } else if (mv.table === 'content_storyline_members') {
          if (mv.action === 'member_retarget') {
            await client.query(`UPDATE content_storyline_members SET source_id=$2 WHERE id=$1::uuid`, [mv.id, mv.from?.source_id]);
            out.membersRestored += 1;
          } else if (mv.action === 'member_delete' && mv.from) {
            await client.query(
              `INSERT INTO content_storyline_members (id, workspace_id, storyline_id, ordinal, source_kind, source_id, role, decision_id, at, event, pinned)
               VALUES ($1::uuid,(SELECT workspace_id FROM content_storylines WHERE id=$2::uuid),$2::uuid,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)
               ON CONFLICT (storyline_id, source_kind, source_id, role, COALESCE(decision_id,'')) DO NOTHING`,
              [mv.id, mv.from.storyline_id, mv.from.ordinal, 'meeting_question', mv.from.source_id, mv.from.role, mv.from.decision_id || null, mv.from.at, JSON.stringify(mv.from.event ?? {}), mv.from.pinned ?? false],
            );
            out.membersRestored += 1;
          }
        }
      }
      const restoredMeta = { ...(backup.metadata ?? {}) };
      for (const k of DEDUPE_META_KEYS) delete restoredMeta[k];
      await client.query(
        `UPDATE mn_open_questions SET node_status='active', retracted_at=NULL, updated_at=NOW(),
           metadata=$2::jsonb, times_raised=$3::int,
           last_raised_meeting_id=CASE WHEN $4::text IS NULL THEN last_raised_meeting_id ELSE $4::uuid END,
           status=COALESCE($5, status)
         WHERE id=$1::uuid`,
        [r.id, JSON.stringify(restoredMeta), backup.timesRaised ?? 1, backup.lastRaisedMeetingId ?? null, backup.status ?? null],
      );
      out.restored += 1;
    }
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** 执行后核验：每个工作区活跃问题数 */
export async function verifyCounts(): Promise<Array<{ workspaceId: string; active: number; retractedByDedupe: number; retractedOther: number }>> {
  const { rows } = await q(
    `SELECT workspace_id::text AS wid,
       count(*) FILTER (WHERE node_status='active') AS active,
       count(*) FILTER (WHERE node_status='retracted' AND metadata ? 'dedupeRun') AS retracted_by_dedupe,
       count(*) FILTER (WHERE node_status='retracted' AND NOT (metadata ? 'dedupeRun')) AS retracted_other
     FROM mn_open_questions GROUP BY 1 ORDER BY 1`,
  );
  return rows.map((r) => ({ workspaceId: r.wid, active: Number(r.active), retractedByDedupe: Number(r.retracted_by_dedupe), retractedOther: Number(r.retracted_other) }));
}
