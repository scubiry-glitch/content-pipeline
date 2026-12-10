// api/src/modules/meeting-notes/dedupe/meetingMerge.ts
// 会议归并（same_as 视图层落地）的共享查询：一个会议行在归并口径下的状态。
// 052 迁移把「无轴数据的 same_as 副本」从 v_mn_meeting 过滤；本模块给路由提供
// 404 + canonical 指引（无数据副本）与 sameAs 提示（有数据副本）所需的判定。
// 规则：不改表数据，只读。

export interface MeetingMergeInfo {
  /** assets 里存在这个会议行 */
  exists: boolean;
  /** 被人工隐藏（空壳软删） */
  hidden: boolean;
  /** same_as 登记：这个 id 是副本，指向正身 */
  canonicalMeetingId: string | null;
  canonicalTitle: string | null;
  mergeReason: string | null;
  /** 副本自身是否产生了轴数据（有数据时不从视图过滤，详情页显示提示条） */
  hasAxisData: boolean;
}

const MERGE_LOOKUP_SQL = `
  SELECT a.id::text AS id,
         COALESCE(a.is_hidden, FALSE) AS hidden,
         s.canonical_meeting_id,
         c.title AS canonical_title,
         s.reason AS merge_reason,
         mn_meeting_has_axis_data(a.id) AS has_axis_data
    FROM assets a
    LEFT JOIN mn_meeting_same_as s
      ON s.workspace_id = a.workspace_id AND s.meeting_id = a.id
    LEFT JOIN assets c
      ON c.id::text = s.canonical_meeting_id
   WHERE a.id::text = $1
   LIMIT 1`;

/** 查一个会议在归并口径下的状态；资产不存在返回 { exists:false }（DB 异常向上抛）。 */
export async function queryMeetingMerge(db: MeetingMergeDb, meetingId: string): Promise<MeetingMergeInfo> {
  const res = await db.query(MERGE_LOOKUP_SQL, [meetingId]);
  const row = res.rows?.[0];
  if (!row) return { exists: false, hidden: false, canonicalMeetingId: null, canonicalTitle: null, mergeReason: null, hasAxisData: false };
  return {
    exists: true,
    hidden: row.hidden === true,
    canonicalMeetingId: row.canonical_meeting_id ?? null,
    canonicalTitle: row.canonical_title ?? null,
    mergeReason: row.merge_reason ?? null,
    hasAxisData: row.has_axis_data === true,
  };
}

/**
 * 路由用的归并判定：
 * - 资产不存在或被隐藏 → { status:'not_found' }
 * - same_as 副本且无轴数据（视图已滤） → { status:'merged_redirect' }（404 + canonical 指引，前端重定向正身）
 * - 其余（正身 / 有数据的副本） → { status:'ok' }；isDuplicate 为 true 时详情页展示同场提示条
 */
export type MeetingMergeDecision =
  | { status: 'ok'; isDuplicate: false; info: MeetingMergeInfo }
  | { status: 'ok'; isDuplicate: true; info: MeetingMergeInfo & { canonicalMeetingId: string; mergeReason: string } }
  | { status: 'not_found'; info: MeetingMergeInfo }
  | { status: 'merged_redirect'; info: MeetingMergeInfo & { canonicalMeetingId: string; canonicalTitle: string | null; mergeReason: string } };

export function decideMeetingMerge(info: MeetingMergeInfo): MeetingMergeDecision {
  if (!info.exists || info.hidden) return { status: 'not_found', info };
  if (info.canonicalMeetingId && !info.hasAxisData) {
    return { status: 'merged_redirect', info: { ...info, canonicalMeetingId: info.canonicalMeetingId, mergeReason: info.mergeReason ?? 'duplicate' } };
  }
  if (info.canonicalMeetingId) {
    return { status: 'ok', isDuplicate: true, info: { ...info, canonicalMeetingId: info.canonicalMeetingId, mergeReason: info.mergeReason ?? 'duplicate' } };
  }
  return { status: 'ok', isDuplicate: false, info };
}

/** detail / topics 404 响应体（带 canonical 指引，前端据此重定向） */
export function meetingNotFoundBody(decision: Extract<MeetingMergeDecision, { status: 'not_found' | 'merged_redirect' }>) {
  const body: Record<string, unknown> = { error: 'Not Found', code: 'MEETING_NOT_FOUND' };
  if (decision.status === 'merged_redirect') {
    body.canonicalMeetingId = decision.info.canonicalMeetingId;
    body.canonicalTitle = decision.info.canonicalTitle ?? null;
    body.mergeReason = decision.info.mergeReason;
  }
  return body;
}

/** 详情 payload 里的同场提示（有轴数据的副本，等第三级数据归并） */
export interface SameAsHint {
  canonicalMeetingId: string;
  canonicalTitle: string | null;
  reason: string;
}

interface MeetingMergeDb {
  query(sql: string, params?: unknown[]): Promise<{ rows?: any[] }>;
}
