import type { MeetingNotesDeps } from '../types.js';

// 早期全库快照的会议来源可能跨工作区。对比、恢复和前版计算都不能复用这些快照。
// 查询外层的 mn_axis_versions 必须同时按 workspace_id 过滤。
export const visibleSnapshot = `NOT EXISTS (
  SELECT 1 FROM jsonb_array_elements_text(
    COALESCE(mn_axis_versions.snapshot #> '{_meta,meetingIds}', '[]'::jsonb)
  ) AS member(mid)
  WHERE NOT EXISTS (
    SELECT 1 FROM assets a WHERE a.id::text = member.mid
      AND a.workspace_id = mn_axis_versions.workspace_id
  )
)`;

export async function meetingsForVersion(
  db: MeetingNotesDeps['db'], workspaceId: string,
  scope: { kind: string; id?: string | null },
): Promise<string[]> {
  if (!workspaceId) throw new Error('未找到运行的工作区');
  if (scope.kind === 'library') {
    const r = await db.query(
      `SELECT id FROM assets WHERE workspace_id = $1
         AND (type IN ('meeting_note', 'meeting_minutes') OR metadata ? 'meeting_kind')
         ORDER BY created_at DESC`, [workspaceId]);
    return r.rows.map(row => String(row.id));
  }
  if (!scope.id) return [];
  if (scope.kind === 'meeting') {
    const r = await db.query('SELECT id FROM assets WHERE id = $1 AND workspace_id = $2', [scope.id, workspaceId]);
    return r.rows.map(row => String(row.id));
  }
  const r = await db.query(
    `SELECT m.meeting_id::text AS id
       FROM mn_scope_members m
       JOIN mn_scopes s ON m.scope_id = s.id AND s.workspace_id = m.workspace_id
       JOIN assets a ON a.id::text = m.meeting_id::text AND a.workspace_id = m.workspace_id
      WHERE m.scope_id = $1 AND m.workspace_id = $2 AND s.kind = $3
      ORDER BY m.meeting_id`, [scope.id, workspaceId, scope.kind]);
  return r.rows.map(row => String(row.id));
}
