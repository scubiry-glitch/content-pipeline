import { buildStage0 } from '../runs/staged/stage0.js';
import type { SuggestDb } from '../scope/suggestRepository.js';
import { visibleAsset } from '../scope/visibility.js';

// A progress report can have a turn but no new ledger entry. Only read the
// requested turns for the visible page, never hand off the whole transcript.
export async function readReportExcerpts(
  db: SuggestDb,
  ws: string,
  scope: string | null,
  reports: { meetingId: string; turn?: number }[],
) {
  const wanted = new Map<string, Set<number>>();
  for (const { meetingId, turn } of reports) {
    if (!turn || !Number.isSafeInteger(turn) || turn < 1) continue;
    if (!wanted.has(meetingId)) wanted.set(meetingId, new Set());
    wanted.get(meetingId)!.add(turn);
  }
  const snippets = new Map<string, Map<number, string>>();
  if (!wanted.size) return snippets;
  const { rows } = await db.query(
    `SELECT a.id,a.content FROM assets a
    JOIN v_mn_meeting m ON m.workspace_id=$1 AND m.id=a.id
    WHERE a.workspace_id=$1 AND a.id=ANY($2::text[]) AND ${visibleAsset('a')}
      AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM mn_scope_members s
        WHERE s.workspace_id=$1 AND s.scope_id=$3 AND s.meeting_id::text=a.id))`,
    [ws, [...wanted.keys()], scope],
  );
  for (const { id, content } of rows) {
    if (!content || !wanted.has(id)) continue;
    const turns = buildStage0({ content }).turns;
    const excerpts = new Map<number, string>();
    for (const n of wanted.get(id)!) {
      const t = turns[n - 1];
      if (t?.n === n && t.text.trim()) excerpts.set(n, Array.from(t.text.trim()).slice(0, 160).join(''));
    }
    snippets.set(id, excerpts);
  }
  return snippets;
}
