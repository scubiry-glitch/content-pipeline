import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';

type Options = { apply?: string; undo?: string };
type Pair = { keep: string; retract: string };

// 严格同文、同归属、同锚点、同元数据。用数据库比较，避免 JS 转换时间和大整数丢失精度。
const eligible = `
  SELECT q.id, q.created_at, md5(to_jsonb(q)::text) AS version,
         to_jsonb(q) - ARRAY['id','created_at','updated_at'] AS contents
    FROM mn_open_questions q
   WHERE q.workspace_id=$1 AND q.first_raised_meeting_id=$2
     AND (q.last_raised_meeting_id IS NULL OR q.last_raised_meeting_id=$2)
     AND q.node_status='active' AND q.retracted_at IS NULL AND q.status='open'
     AND q.source='llm_extracted' AND q.times_raised=1 AND btrim(q.text)<>''
     AND jsonb_typeof(q.metadata)='object' AND NOT (q.metadata ? 'exactDedupe')
     AND NOT EXISTS (SELECT FROM mn_relations r WHERE r.workspace_id=$1 AND (r.src_id=q.id OR r.dst_id=q.id))
     AND NOT EXISTS (SELECT FROM content_storyline_members m WHERE m.workspace_id=$1 AND m.source_id=q.id::text)
   ORDER BY q.id`;

const restore = `
  SELECT q.id, q.metadata->'exactDedupe'->>'keep' AS keeper, md5(to_jsonb(q)::text) AS version
    FROM mn_open_questions q
   WHERE q.workspace_id=$1 AND q.first_raised_meeting_id=$2 AND q.node_status='retracted'
     AND q.source='llm_extracted' AND q.retracted_at=q.updated_at
     AND q.metadata->'exactDedupe'->>'batch'=$3
   ORDER BY q.id`;

/** 独占空闲连接。每次执行重新计算计划，确认摘要只对同区、同会议、同一批版本生效。 */
export async function reviewQuestions(c: PoolClient, ws: string, meeting: string, options: Options = {}) {
  const {apply, undo} = options;
  await c.query('BEGIN ISOLATION LEVEL SERIALIZABLE ' + (apply ? 'READ WRITE' : 'READ ONLY'));
  try {
    await c.query("SELECT set_config('app.workspace_id',$1,true)", [ws]);
    const lock = apply ? ' FOR UPDATE' : '';
    const { rows } = undo
      ? await c.query(restore + lock, [ws, meeting, undo])
      : await c.query(`WITH candidates AS (${eligible}${lock})
          SELECT id, version, first_value(id) OVER (PARTITION BY contents ORDER BY created_at,id) AS keeper
          FROM candidates ORDER BY id`, [ws,meeting]);
    const pairs: Pair[] = rows.filter(r => r.keeper !== r.id).map(r => ({keep:r.keeper, retract:r.id}));
    const digest = createHash('sha256').update(JSON.stringify([ws, meeting, undo, rows])).digest('hex');
    if (apply) {
      if (apply !== digest || !pairs.length) throw new Error('确认摘要过期或无可执行项，请重新预览');
      for (const pair of pairs) {
        const result = undo
          ? await c.query(`UPDATE mn_open_questions SET node_status='active', retracted_at=NULL,
              updated_at=now(), metadata=metadata-'exactDedupe'
              WHERE workspace_id=$1 AND first_raised_meeting_id=$2 AND id=$3 AND metadata->'exactDedupe'->>'batch'=$4`,
              [ws, meeting, pair.retract, undo])
          : await c.query(`UPDATE mn_open_questions SET node_status='retracted', retracted_at=now(), updated_at=now(),
              metadata=metadata || jsonb_build_object('exactDedupe',jsonb_build_object('keep',$4::text,'batch',$5::text))
              WHERE workspace_id=$1 AND first_raised_meeting_id=$2 AND id=$3 AND node_status='active'`,
              [ws, meeting, pair.retract, pair.keep, digest]);
        if (result.rowCount !== 1) throw new Error('记录已变更，整批回滚');
      }
    }
    await c.query('COMMIT');
    return {action: undo ? 'restore' : 'retract', applied: Boolean(apply), pairs, digest};
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  }
}
