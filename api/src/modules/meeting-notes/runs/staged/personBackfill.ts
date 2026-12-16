import type { DatabaseAdapter } from '../../types.js';

const targets: Array<[string, string, string, string]> = [
  ['mn_commitments', 'person_id', 'raw_name', 'meeting_id'],
  ['mn_decisions', 'proposer_person_id', 'proposer_raw_name', 'meeting_id'],
  ['mn_open_questions', 'owner_person_id', 'owner_raw_name', 'first_raised_meeting_id'],
  ['mn_stances', 'person_id', 'raw_name', 'meeting_id'],
  ['mn_claims', 'speaker_person_id', 'speaker_raw_name', 'meeting_id'],
];

function activeStaged(table: string) {
  const active = table === 'mn_stances' || table === 'mn_claims' ? '' : " AND node_status = 'active'";
  return " AND source = 'staged'" + active;
}

// Late-arriving unlinked references can outlive their review item. They are never attendance evidence.
export async function unlinkedPersonNames(db: DatabaseAdapter, workspaceId: string) {
  const sql = targets.map(
    ([table, col, rawCol, meetingCol]) =>
      `SELECT ${meetingCol}::text AS meeting_id, ${rawCol} AS raw_name FROM ${table}
      WHERE workspace_id=$1::uuid AND ${col} IS NULL AND ${rawCol} IS NOT NULL${activeStaged(table)}`,
  );
  const result = await db.query(sql.join(' UNION '), [workspaceId]);
  return result.rows as Array<{ meeting_id: string; raw_name: string }>;
}

/**
 * 复核确认人物后，把 raw_name 命中、person_id 仍为空的行补上。
 * meetingId 与 workspaceId 至少给一个（防止全库更新）；返回更新行数。
 */
export async function backfillResolvedPerson(
  db: DatabaseAdapter,
  args: {
    meetingId: string | null;
    workspaceId: string | null;
    names: string[];
    personId: string;
    activeStagedOnly?: boolean;
  },
): Promise<number> {
  const names = [...new Set(args.names.map((n) => String(n ?? '').trim()).filter(Boolean))];
  if (names.length === 0 || (!args.meetingId && !args.workspaceId)) return 0;
  const params = [args.personId, names, args.meetingId, args.workspaceId];
  let total = 0;
  for (const [table, col, rawCol, meetingCol] of targets) {
    const guard = args.activeStagedOnly ? activeStaged(table) : '';
    const r = await db.query(
      `UPDATE ${table}
          SET ${col} = $1::uuid, updated_at = NOW()
        WHERE ${col} IS NULL
          AND ${rawCol} = ANY($2::text[])
          AND ($3::uuid IS NULL OR ${meetingCol} = $3::uuid)
          AND ($4::uuid IS NULL OR workspace_id = $4::uuid)${guard}`,
      params,
    );
    total += (r as { rowCount?: number }).rowCount ?? 0;
  }
  return total;
}
