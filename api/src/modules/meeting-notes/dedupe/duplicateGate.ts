// dedupe/duplicateGate.ts — 入队前判断：这份会议文档是不是“已经分析过的同一场会议”的重复件
//
// 是 → 自动触发（上传 / 定时 / 级联）的单场分析直接跳过，省一整轮 LLM。
// 判定：
//   1. mn_meeting_same_as 里已有映射（每日整理 / 人工标注）→ 用它；
//   2. 否则现场检测（与 detectSameMeetings 同一规则，确定性、无 LLM）：只取与本文档相关的那一组；
//   3. 本文档必须不是规范文档（规范 = 内容最长的那份），且规范文档已有分析结果（metadata.analysis）。
// 手动触发（triggeredBy='manual'）不拦，用户点了“重新分析”就照跑。MN_SKIP_DUPLICATE_MEETINGS=0 整体关闭。
import { detectSameMeetings, type SameMeetingReason } from './sameMeeting.js';

export interface GateDb {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
}

export interface DuplicateVerdict {
  canonicalMeetingId: string;
  reason: SameMeetingReason | 'manual' | string;
  source: 'mapped' | 'detected';
}

export function duplicateGateEnabled(): boolean {
  return process.env.MN_SKIP_DUPLICATE_MEETINGS !== '0';
}

export async function findAnalyzedDuplicate(db: GateDb, meetingId: string): Promise<DuplicateVerdict | null> {
  const id = String(meetingId ?? '').trim();
  if (!id) return null;
  const self = await db.query(`SELECT workspace_id::text AS ws FROM assets WHERE id::text = $1`, [id]);
  const ws = self.rows[0]?.ws as string | undefined;
  if (!ws) return null;

  let verdict: DuplicateVerdict | null = null;
  const mapped = await db.query(
    `SELECT canonical_meeting_id, reason FROM mn_meeting_same_as WHERE workspace_id = $1::uuid AND meeting_id = $2`,
    [ws, id],
  );
  if (mapped.rows[0] && String(mapped.rows[0].canonical_meeting_id) !== id) {
    verdict = { canonicalMeetingId: String(mapped.rows[0].canonical_meeting_id), reason: String(mapped.rows[0].reason), source: 'mapped' };
  } else {
    const r = await db.query(
      `SELECT v.id::text AS id, v.meeting_date, COALESCE(a.metadata->>'originalTitle', a.title) AS title, a.content
         FROM v_mn_meeting v JOIN assets a ON a.id::text = v.id::text
        WHERE a.workspace_id = $1::uuid`,
      [ws],
    );
    if (!r.rows.some((x: any) => String(x.id) === id)) return null;
    const hit = detectSameMeetings(r.rows.map((x: any) => ({
      id: String(x.id), title: String(x.title ?? ''), content: String(x.content ?? ''), meetingDate: x.meeting_date ?? null,
    }))).find((d) => d.meetingId === id);
    if (hit) verdict = { canonicalMeetingId: hit.canonicalMeetingId, reason: hit.reason, source: 'detected' };
  }
  if (!verdict) return null;

  const analyzed = await db.query(
    `SELECT 1 FROM assets WHERE id::text = $1 AND workspace_id = $2::uuid AND metadata ? 'analysis'`,
    [verdict.canonicalMeetingId, ws],
  );
  return analyzed.rows.length > 0 ? verdict : null;
}
