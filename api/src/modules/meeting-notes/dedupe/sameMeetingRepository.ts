// dedupe/sameMeetingRepository.ts — 同一场会议映射的读写（mn_meeting_same_as）
// workspaceId 为必填显式参数（规则 9）；检测只在同一工作区内进行。
import { detectSameMeetings, type SameMeetingResult } from './sameMeeting.js';

export interface SameMeetingDb {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
}

/** meeting_id → canonical_meeting_id（多个工作区一起读）；没有映射的会议不在 map 里 */
export async function loadSameMeetingMap(db: SameMeetingDb, workspaceIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(workspaceIds.filter(Boolean))];
  if (ids.length === 0) return new Map();
  const r = await db.query(
    `SELECT meeting_id, canonical_meeting_id FROM mn_meeting_same_as WHERE workspace_id = ANY($1::uuid[])`,
    [ids],
  );
  return new Map(r.rows.map((x: any) => [String(x.meeting_id), String(x.canonical_meeting_id)]));
}

export interface RefreshSameMeetingsResult {
  workspaceId: string;
  meetings: number;
  detected: SameMeetingResult[];
  written: number;
  removed: number;
}

/** 重新检测一个工作区：auto 行整体替换，manual 行保留且不被覆盖。execute=false 只返回检测结果。 */
export async function refreshSameMeetings(
  db: SameMeetingDb,
  workspaceId: string,
  opts: { execute?: boolean } = {},
): Promise<RefreshSameMeetingsResult> {
  const ws = String(workspaceId ?? '').trim();
  if (!ws) throw new Error('refreshSameMeetings: workspaceId is required');
  // 标题用改名前的原标题：录音时间戳、导入文件名才是识别依据（摘要起的新标题不带这些）
  const r = await db.query(
    `SELECT v.id::text AS id, v.meeting_date, COALESCE(a.metadata->>'originalTitle', a.title) AS title, a.content
       FROM v_mn_meeting v JOIN assets a ON a.id::text = v.id::text
      WHERE a.workspace_id = $1::uuid`,
    [ws],
  );
  const detected = detectSameMeetings(r.rows.map((x: any) => ({
    id: String(x.id), title: String(x.title ?? ''), content: String(x.content ?? ''), meetingDate: x.meeting_date ?? null,
  })));
  const out: RefreshSameMeetingsResult = { workspaceId: ws, meetings: r.rows.length, detected, written: 0, removed: 0 };
  if (!opts.execute) return out;

  const keep = detected.map((d) => d.meetingId);
  const del = await db.query(
    `DELETE FROM mn_meeting_same_as WHERE workspace_id = $1::uuid AND source = 'auto' AND NOT (meeting_id = ANY($2::text[]))`,
    [ws, keep],
  );
  out.removed = del.rowCount ?? 0;
  for (const d of detected) {
    const w = await db.query(
      `INSERT INTO mn_meeting_same_as (workspace_id, meeting_id, canonical_meeting_id, reason, containment, jaccard, source)
       VALUES ($1::uuid, $2, $3, $4, $5, $6, 'auto')
       ON CONFLICT (workspace_id, meeting_id) DO UPDATE SET
         canonical_meeting_id = EXCLUDED.canonical_meeting_id, reason = EXCLUDED.reason,
         containment = EXCLUDED.containment, jaccard = EXCLUDED.jaccard, detected_at = NOW()
       WHERE mn_meeting_same_as.source = 'auto'`,
      [ws, d.meetingId, d.canonicalMeetingId, d.reason, d.containment, d.jaccard],
    );
    out.written += w.rowCount ?? 0;
  }
  return out;
}
