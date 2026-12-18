import { sourceKey } from './aggregation.js';

// Restrict line lookup to visible sources supplied by the caller. Never return titles or other members.
export async function memoryLineHints(
  db: { query(sql: string, p?: any[]): Promise<{ rows: any[] }> },
  workspace: string,
  actions: { id: string; mid: string }[],
  scope: string | null,
) {
  const lines = new Map<string, { key: string; known: number }>();
  if (!actions.length) return lines;
  const ready = await db.query("SELECT to_regclass('cl_storyline_growth_events') IS NOT NULL AS installed");
  if (!ready.rows[0]?.installed) return lines;
  const rows = await db.query(
    `SELECT DISTINCT ON(meeting_id) meeting_id,active,assignments,created_at
 FROM cl_storyline_growth_events WHERE workspace_id=$1 AND scope_id IS NOT DISTINCT FROM $2::uuid
 AND meeting_id=ANY($3::text[]) ORDER BY meeting_id,event_id DESC`,
    [workspace, scope, [...new Set(actions.map((a) => a.mid))]],
  );
  const visible = new Map(actions.map((a) => [sourceKey({ kind: 'meeting_signal', id: a.id }), a]));
  for (const r of rows.rows) {
    if (!r.active || !Array.isArray(r.assignments)) continue;
    const ambiguous = new Set<string>();
    for (const pair of r.assignments) {
      if (!Array.isArray(pair) || typeof pair[1] !== 'string' || !pair[1]) continue;
      const item = visible.get(pair[0]);
      if (!item || r.meeting_id !== item.mid) continue;
      const old = lines.get(item.id);
      if (old && old.key !== pair[1]) ambiguous.add(item.id);
      lines.set(item.id, { key: pair[1], known: +new Date(r.created_at) });
    }
    for (const id of ambiguous) lines.delete(id);
  }
  return lines;
}
