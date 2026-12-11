import type { DatabaseAdapter } from '../types.js';
import { getMeetingTopicBriefs } from '../l3/topicBriefService.js';
import { readMeetingPersonNames } from '../l3/meetingViewRows.js';

/** Called only after the existing share token and expiry checks. No workspace-wide or editing access. */
export async function readSharedPresentation(db: DatabaseAdapter, meetingId: string) {
  const asset = (await db.query(`SELECT workspace_id FROM assets WHERE id=$1 AND is_deleted IS NOT TRUE`, [meetingId])).rows[0];
  if (!asset?.workspace_id) return null;
  const ws = String(asset.workspace_id);
  const [topics, names, reviews] = await Promise.allSettled([
    getMeetingTopicBriefs(db, ws, meetingId, 'share'),
    readMeetingPersonNames(db, meetingId),
    db.query(`SELECT mp.raw_label,mp.status,mp.confirmed_person_id::text AS id,p.canonical_name AS name
      FROM mn_meeting_participants mp JOIN assets a ON a.id=mp.meeting_id::text
      LEFT JOIN mn_people p ON p.id=mp.confirmed_person_id
      WHERE mp.meeting_id=$1 AND a.workspace_id=$2 AND mp.status IN ('confirmed','rejected')`, [meetingId,ws]),
  ]);
  const participantReview: Record<string, { reviewed: boolean; rejected: boolean; canonicalName: string | null; confirmedId: string | null }> = Object.create(null);
  if (reviews.status === 'fulfilled') for (const row of reviews.value.rows) participantReview[row.raw_label] = {
    reviewed: row.status === 'confirmed', rejected: row.status === 'rejected', canonicalName: row.name ?? null, confirmedId: row.id ?? null,
  };
  return {
    topics: topics.status === 'fulfilled' ? topics.value : null,
    topicError: topics.status === 'rejected' || !topics.value ||
      (topics.value.aggregationComplete === false && topics.value.topics.length === 0) ? '本场议题读取暂不可用' : null,
    personNames: names.status === 'fulfilled' ? names.value : {}, participantReview,
  };
}
