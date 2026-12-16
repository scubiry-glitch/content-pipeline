import { meetingHeading, type MeetingClue } from './subjectGrowth.js';
import type { SuggestDb } from './suggestRepository.js';

type Binding = { meetingId: string; scopeId: string; boundAt?: string };
type Example = { scopeId: string; day: string; title: string };

export async function readProjectHistory(db: SuggestDb, ws: string): Promise<Binding[]> {
  const r = await db.query(
    `SELECT m.meeting_id::text AS "meetingId",m.scope_id::text AS "scopeId",
 to_char(m.bound_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "boundAt"
 FROM mn_scope_members m JOIN mn_scopes s ON s.id=m.scope_id AND s.workspace_id=$1
 WHERE m.workspace_id=$1 AND s.kind='project' AND m.reason IS DISTINCT FROM 'adr008:classification:v1'`,
    [ws],
  );
  return r.rows;
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
function heading(m: MeetingClue) {
  const title = meetingHeading(m.title).toLowerCase();
  const day = m.date?.slice(0, 10);
  if (!day || !/^\d{4}-\d\d-\d\d$/.test(day)) return;
  const [first, second] = segmenter.segment(title);
  if (!first?.isWordLike || !second?.isWordLike || first.segment.length < 2 || second.segment.length < 2) return;
  return { day, title, prefix: first.segment + second.segment, object: second.segment };
}

// 只复用已存在的项目。历史样本来自本次读取的可见会议，不采用系统自己的回标。
export function projectFromHistory(meetings: MeetingClue[], history: Binding[]) {
  const examples = new Map<string, Example[]>();
  const byId = new Map(meetings.map((m) => [m.id, m]));
  const bound = new Set<string>();
  for (const b of history) {
    const m = byId.get(b.meetingId);
    if (!m) continue;
    bound.add(m.id);
    const h = heading(m);
    if (!h) continue;
    if (!examples.has(h.prefix)) examples.set(h.prefix, []);
    examples.get(h.prefix)!.push({ ...h, scopeId: b.scopeId });
  }
  return (meeting: MeetingClue) => {
    if (!examples.size || bound.has(meeting.id)) return;
    const h = heading(meeting);
    if (!h) return;
    const rows = examples.get(h.prefix) ?? [];
    if (new Set(rows.map((r) => r.scopeId)).size !== 1) return;
    const earlier = rows.filter((r) => r.day < h.day);
    if (new Set(earlier.map((r) => r.day)).size < 2 || new Set(earlier.map((r) => r.title)).size < 2) return;
    return { scopeId: rows[0].scopeId, name: h.object };
  };
}
