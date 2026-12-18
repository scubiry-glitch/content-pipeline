import type { SuggestDb } from './suggestRepository.js';
import { meetingFamilies } from './scopeDiscovery.js';
import { visibleAsset, visibleMeeting } from './visibility.js';

export async function visibleFamilies(db: SuggestDb, ws: string, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const docs = await db.query(
    `SELECT a.id,md5(nullif(regexp_replace(a.content,'[[:space:]]+','','g'),'')) AS fingerprint
    FROM assets a WHERE a.workspace_id=$1 AND a.id=ANY($2::text[]) AND ${visibleAsset('a')}`,
    [ws, ids],
  );
  const same = new Map<string, string>();
  if ((await db.query("SELECT to_regclass('mn_meeting_same_as') AS present")).rows[0]?.present) {
    const aliases = await db.query(
      `SELECT m.meeting_id,m.canonical_meeting_id FROM mn_meeting_same_as m
      WHERE m.workspace_id=$1 AND m.meeting_id::text=ANY($2::text[]) AND ${visibleMeeting('m.canonical_meeting_id')}`,
      [ws, ids],
    );
    for (const row of aliases.rows) same.set(row.meeting_id, row.canonical_meeting_id);
  }
  return meetingFamilies(
    docs.rows.map((d) => ({ id: d.id, text: d.fingerprint ?? '' })),
    same,
  );
}
