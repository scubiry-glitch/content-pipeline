import { buildStage0 } from '../runs/staged/stage0.js';
import { logicSnapshotSchema, restoreLogic } from '../runs/staged/stageLogic.js';
import { meetingFamilies } from '../scope/scopeDiscovery.js';
import { visibleAsset } from '../scope/visibility.js';
import type { SuggestDb } from '../scope/suggestRepository.js';
import type { BusinessEdge, BusinessPoint } from './businessRelations.js';

// 只解析最近一次成功分析。先选版本再校验，失败或空快照都不能复活旧线索。
export async function readLogicClues(
  db: SuggestDb,
  ws: string,
  points: Map<string, BusinessPoint>,
  meetings: Map<string, { at: string }>,
  compatible: (meeting: string, b: BusinessPoint, a: BusinessPoint) => boolean,
  edges: BusinessEdge[],
) {
  const ids = [...new Set([...points.values()].map((f) => f.meetingId).filter((m) => meetings.has(m)))];
  if (ids.length < 2) return [];
  const { rows } = await db.query(
    `WITH latest AS (
 SELECT DISTINCT ON (r.scope_id) r.scope_id::text AS meeting,r.metadata#>'{staged,stage2}' AS s
 FROM mn_runs r JOIN assets a ON a.workspace_id=$1 AND a.id=r.scope_id::text
 WHERE r.workspace_id=$1 AND r.module='mn' AND r.state='succeeded' AND r.scope_kind='meeting'
 AND r.scope_id::text=ANY($2::text[]) AND r.finished_at>=a.created_at AND ${visibleAsset('a')}
 ORDER BY r.scope_id,r.finished_at DESC,r.id DESC)
 SELECT meeting,s->'logic' AS logic FROM latest WHERE s->>'promptVersion' IN ('stage2@v2','stage2@v3')
 AND NOT (s?'error') AND s->'errors'='[]'::jsonb AND s->>'skipped' IS NULL
 AND jsonb_typeof(s->'logic')='array' AND s->'logic'<>'[]'::jsonb`,
    [ws, ids],
  );
  if (!rows.length) return [];
  const docs = await db.query(
    `SELECT a.id,a.content AS text FROM assets a
 WHERE a.workspace_id=$1 AND a.id=ANY($2::text[]) AND a.content IS NOT NULL AND ${visibleAsset('a')}`,
    [ws, ids],
  );
  const families = meetingFamilies(docs.rows, new Map());
  const bodies = new Map<string, string>(docs.rows.map((d) => [d.id, d.text]));
  const turns = new Map<string, string[]>();
  function speech(id: string) {
    if (!turns.has(id))
      turns.set(
        id,
        buildStage0({ content: bodies.get(id) ?? '' }).turns.map((t) => t.text),
      );
    return turns.get(id)!;
  }
  // 假设在信号投影中只有短标题。仅在有逻辑快照时复核原始端点与锚点。
  const assumptions = [...points.values()].filter((p) => p.kind === 'assumption');
  const originals = new Map<string, { text: string; anchor_turns: number[]; meeting_id: string }>();
  if (assumptions.length) {
    const records = await db.query(
      `SELECT id,text,anchor_turns,meeting_id FROM mn_assumptions
    WHERE workspace_id=$1 AND id=ANY($2::uuid[]) AND retracted_at IS NULL
    AND confidentiality IN ('internal','public')`,
      [ws, assumptions.map((a) => a.id)],
    );
    for (const r of records.rows) originals.set(r.id, r);
  }
  const nodes = [...points].flatMap(([label, f]) => {
    const doc = meetings.get(f.meetingId);
    const original = f.kind === 'assumption' ? originals.get(f.id) : undefined;
    if (original && original.meeting_id === f.meetingId)
      f = { ...f, text: original.text, anchors: original.anchor_turns };
    if (!doc || !bodies.has(f.meetingId) || !f.anchors?.length) return [];
    return [
      {
        label,
        key: 'mn.' + label,
        meeting: f.meetingId,
        day: doc.at.slice(0, 10),
        text: f.text,
        workspace: ws,
        turns: f.anchors,
      },
    ];
  });
  const result: BusinessEdge[] = [];
  for (const row of rows) {
    const snapshot = logicSnapshotSchema.safeParse(row.logic);
    const at = meetings.get(row.meeting)?.at;
    if (!snapshot.success || !at || !bodies.has(row.meeting)) continue;
    const day = at.slice(0, 10);
    const claims = restoreLogic(
      {
        workspace: ws,
        meeting: row.meeting,
        day,
        turns: speech(row.meeting),
        current: nodes.filter((n) => n.meeting === row.meeting),
        history: nodes.filter((n) => n.day < day && families.get(n.meeting) !== families.get(row.meeting)),
      },
      snapshot.data,
    ).filter((c) => {
      const a = points.get(c.src)!,
        b = points.get(c.dst)!;
      if (
        !compatible(row.meeting, b, a) ||
        !nodes
          .find((n) => n.label === c.dst)
          ?.turns.some((t) => {
            const body = speech(b.meetingId)[t - 1];
            return body?.includes(c.old) && !body.includes('<!--') && !body.includes('-->');
          })
      )
        return false;
      if (c.kind !== 'conflicts_with') return true;
      return (
        ![a, b].some((f) =>
          ['superseded', 'cancelled', 'done', 'resolved', 'closed'].includes(f.state ?? ''),
        ) &&
        !edges.some(
          (e) =>
            e.status === 'active' &&
            e.from === c.src &&
            e.to === c.dst &&
            ['supersedes', 'same_as', 'reaffirms'].includes(e.rel),
        )
      );
    });
    const complete =
      claims.filter((c) => c.kind === 'merges_from').length ===
      snapshot.data.filter((c) => c.kind === 'merges_from').length;
    for (const c of claims) {
      if (!complete && c.kind === 'merges_from') continue;
      result.push({
        from: c.src,
        to: c.dst,
        rel: c.kind,
        status: 'clue',
        cross: true,
        turn: c.turn,
        at,
        meetingId: row.meeting,
      });
    }
  }
  return result;
}
