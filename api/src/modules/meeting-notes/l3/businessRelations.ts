import { L2_RULES } from '../runs/staged/prompts/align.js';
import { visibleAsset } from '../scope/visibility.js';
import type { SuggestDb } from '../scope/suggestRepository.js';
import { readLogicClues } from './logicClues.js';

export type BusinessEdge = {
  from?: string;
  to: string;
  rel: string;
  status: 'active' | 'proposed' | 'clue';
  meetingId: string;
  at: string;
  cross: boolean;
  turn?: number;
};
export type BusinessPoint = {
  id: string;
  kind: string;
  meetingId: string;
  text: string;
  state?: string | null;
  anchors?: number[];
  project?: string;
};
const local = new Map([
  ['underpins', ['assumption', 'decision']],
  ['implements', ['commitment', 'decision']],
  ['blocks', ['question', 'decision']],
  ['resolves', ['decision', 'question']],
  ['contested_by', ['decision', 'tension']],
  ['rejected_at', ['counterfactual', 'decision']],
  ['abstracted_from', ['judgment', 'decision']],
]);
function valid(rel: string, cross: boolean, src: string, dst: string) {
  if (!cross && rel === 'threatens') return src === 'risk' && ['assumption', 'decision'].includes(dst);
  if (!cross) {
    const rule = local.get(rel);
    return rule?.[0] === src && rule[1] === dst;
  }
  if (!Object.hasOwn(L2_RULES, rel)) return false;
  const rule = L2_RULES[rel];
  return rule.src.includes(src) && (rule.dst[0] === 'same' ? src === dst : rule.dst.includes(dst));
}
type Meeting = { at: string; project: string | null };
// 汇报会可能未产生任何新节点。独立检查它的权限、实际归属和时间，不能凭旧承诺取得汇报原文。
export async function readBusinessRelations(
  db: SuggestDb,
  ws: string,
  scope: string | null,
  points: BusinessPoint[],
) {
  if (!ws || !points.length) return [];
  const byKey = new Map(points.map((f) => [f.kind + ':' + f.id, f]));
  const rows = await db.query(
    `SELECT r.src_type,r.src_id,r.dst_type,r.dst_id,r.layer,r.rel,r.status,r.meeting_id,
 (r.status='active' AND r.src_type='mn.meeting' AND r.dst_type='mn.commitment' AND EXISTS(
  SELECT FROM mn_scope_members x JOIN mn_scopes s ON s.workspace_id=$1 AND s.id=x.scope_id
  JOIN mn_commitments c ON c.workspace_id=$1 AND c.id=r.dst_id
  WHERE x.workspace_id=$1 AND x.meeting_id IN (r.src_id,c.meeting_id) AND s.kind='project'
    AND s.status='active' AND x.bound_at>r.created_at)) AS predates_project,
 r.evidence->0->>'turn' AS turn
 FROM mn_relations r WHERE r.workspace_id=$1 AND r.layer IN ('L1','L2')
 AND r.status IN ('active','proposed') AND r.src_type LIKE 'mn.%' AND r.dst_type LIKE 'mn.%'
 AND r.dst_id=ANY($2::uuid[]) AND (r.src_type='mn.meeting' OR r.src_id=ANY($2::uuid[]))`,
    [ws, points.map((f) => f.id)],
  );
  const ids = new Set(points.map((f) => f.meetingId));
  for (const r of rows.rows) if (r.src_type === 'mn.meeting') ids.add(r.src_id);
  const meetings = new Map<string, Meeting>();
  const docs = await db.query(
    `SELECT m.id,m.meeting_date,ARRAY(
 SELECT s.id FROM mn_scope_members x JOIN mn_scopes s ON s.workspace_id=$1 AND s.id=x.scope_id
 WHERE x.workspace_id=$1 AND x.meeting_id::text=m.id AND s.kind='project' AND s.status='active') AS projects
 FROM v_mn_meeting m JOIN assets a ON a.workspace_id=$1 AND m.id=a.id
 WHERE m.workspace_id=$1 AND m.id=ANY($2::text[]) AND m.meeting_date IS NOT NULL AND ${visibleAsset('a')}
 AND ($3::uuid IS NULL OR EXISTS(SELECT FROM mn_scope_members x WHERE x.workspace_id=$1 AND x.scope_id=$3 AND x.meeting_id::text=m.id))`,
    [ws, [...ids], scope],
  );
  for (const m of docs.rows)
    if (m.projects.length <= 1)
      meetings.set(m.id, { at: new Date(m.meeting_date).toISOString(), project: m.projects[0] ?? null });
  const compatible = (id: string, b: BusinessPoint, a?: BusinessPoint) => {
    const from = meetings.get(id),
      to = meetings.get(b.meetingId);
    if (!from || !to || from.project !== to.project) return false;
    if (id === b.meetingId && a?.kind === 'risk') return true;
    return !a || a.project === b.project || (!b.project && b.state === 'superseded' && !!from.project);
  };
  const result: BusinessEdge[] = [];
  for (const r of rows.rows) {
    const src = r.src_type.slice(3),
      dst = r.dst_type.slice(3);
    const from = src + ':' + r.src_id,
      to = dst + ':' + r.dst_id;
    const a = byKey.get(from),
      b = byKey.get(to),
      cross = r.layer === 'L2';
    if (!b || from === to || !valid(r.rel, cross, src, dst)) continue;
    const meetingId = src === 'meeting' ? r.src_id : a?.meetingId;
    if (!meetingId || (r.meeting_id && r.meeting_id !== meetingId)) continue;
    if (!compatible(meetingId, b, a)) {
      // A later project binding cannot erase verified history in the workspace.
      // In a filtered view both meetings must still belong to the selected scope.
      const source = meetings.get(meetingId), target = meetings.get(b.meetingId);
      if (scope || !r.predates_project || !source || !target || !!source.project === !!target.project) continue;
    }
    const at = meetings.get(meetingId)!.at;
    if (cross ? meetingId === b.meetingId || at <= meetings.get(b.meetingId)!.at : meetingId !== b.meetingId)
      continue;
    const turn = Number(r.turn);
    result.push({
      ...(a ? { from } : {}),
      to,
      rel: r.rel,
      status: r.status,
      meetingId,
      at,
      cross,
      ...(Number.isSafeInteger(turn) && turn > 0 ? { turn } : {}),
    });
  }
  const clues = await readLogicClues(db, ws, byKey, meetings, compatible, result);
  return [...result, ...clues];
}
