// 本场重指：把某会议里 fromId 的引用改指到 toId,只作用于该 meeting,不动其他场次、不删源。
// 用于泛指参会人(说话人N)——单场识别成某人,不代表其他场次也是同一人。
type Db = { query(sql: string, params?: any[]): Promise<{ rows: any[] }> };

async function replaceUuidArray(
  db: Db,
  table: string,
  column: string,
  meetingId: string,
  fromId: string,
  toId: string,
): Promise<number> {
  // A side belongs to an item; its meeting and workspace are held on that parent.
  const meetingScope = table === 'mn_consensus_sides'
    ? `EXISTS (SELECT 1 FROM mn_consensus_items item
        WHERE item.id = mn_consensus_sides.item_id AND item.meeting_id = $3
          AND item.workspace_id = mn_consensus_sides.workspace_id)`
    : 'meeting_id = $3';
  const r = await db.query(
    `UPDATE ${table}
        SET ${column} = (
          SELECT COALESCE(array_agg(x ORDER BY first_position), ARRAY[]::uuid[])
            FROM (
              SELECT x, MIN(position) AS first_position
                FROM unnest(array_replace(${column}, $1::uuid, $2::uuid)) WITH ORDINALITY AS values_with_position(x, position)
               GROUP BY x
            ) deduplicated
        )
      WHERE ${meetingScope} AND $1::uuid = ANY(${column})`,
    [fromId, toId, meetingId],
  );
  return (r as any).rowCount ?? 0;
}

// 有 (person, meeting[, key]) 复合 UNIQUE 的表：同一会议里 target 已有行会撞唯一键 → 先删源的对撞行
const UNIQUE_TABLES: Array<{ t: string; extra?: string }> = [
  { t: 'mn_role_trajectory_points', extra: 'scope_id' },
  { t: 'mn_speech_quality' },
  { t: 'mn_silence_signals', extra: 'topic_id' },
  { t: 'mn_focus_map' },
];
// 无 per-meeting 唯一键：直接 UPDATE
// 注:mn_judgments 无 meeting_id 列(用 linked_meeting_ids 数组),无法按会议重指,故不含在内
const PLAIN: Array<{ t: string; c: string }> = [
  { t: 'mn_commitments', c: 'person_id' },
  { t: 'mn_decisions', c: 'proposer_person_id' },
  { t: 'mn_assumptions', c: 'verifier_person_id' },
  { t: 'mn_mental_model_invocations', c: 'invoked_by_person_id' },
  { t: 'mn_cognitive_biases', c: 'by_person_id' },
  { t: 'mn_counterfactuals', c: 'rejected_by_person_id' },
];
const ARRAY_REFS: Array<{ t: string; c: string }> = [
  { t: 'mn_tensions', c: 'between_ids' },
  { t: 'mn_consensus_items', c: 'supported_by' },
  { t: 'mn_consensus_sides', c: 'by_ids' },
];

export interface ReassignResult { table: string; reassigned: number; dropped: number }

export async function reassignMeetingPerson(
  db: Db, meetingId: string, fromId: string, toId: string,
): Promise<ReassignResult[]> {
  if (fromId === toId) throw Object.assign(new Error('不能重指到自己'), { code: 'SAME_ID' });
  const out: ReassignResult[] = [];

  for (const { t, extra } of UNIQUE_TABLES) {
    // 删源在本会议里与 target 撞唯一键的行(person_id 恒 NOT NULL 的 CASCADE 表)
    const keyCols = extra ? `meeting_id, COALESCE(${extra}::text,'')` : `meeting_id`;
    const del = await db.query(
      `DELETE FROM ${t} WHERE person_id=$1 AND meeting_id=$3
         AND (${keyCols}) IN (SELECT ${keyCols} FROM ${t} WHERE person_id=$2 AND meeting_id=$3)`,
      [fromId, toId, meetingId],
    );
    const upd = await db.query(
      `UPDATE ${t} SET person_id=$2 WHERE person_id=$1 AND meeting_id=$3`,
      [fromId, toId, meetingId],
    );
    out.push({ table: t, reassigned: (upd as any).rowCount ?? 0, dropped: (del as any).rowCount ?? 0 });
  }

  for (const { t, c } of PLAIN) {
    const upd = await db.query(`UPDATE ${t} SET ${c}=$2 WHERE ${c}=$1 AND meeting_id=$3`, [fromId, toId, meetingId]);
    out.push({ table: t, reassigned: (upd as any).rowCount ?? 0, dropped: 0 });
  }

  for (const { t, c } of ARRAY_REFS) {
    const n = await replaceUuidArray(db, t, c, meetingId, fromId, toId);
    out.push({ table: t, reassigned: n, dropped: 0 });
  }

  // 注:本场重指**不**把源名字并入目标 aliases。
  // 源可能是泛指(说话人N),加成全局别名会让名字解析在所有场次都错映射到目标(串场污染)。
  // 本场绑定由 metadata.participantOverrides 承载,不需要全局别名。
  return out;
}
