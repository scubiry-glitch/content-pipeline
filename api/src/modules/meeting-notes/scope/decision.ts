import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DatabaseAdapter, MeetingNotesDeps } from '../types.js';
import { reviewOf, excluded, fingerprint, kinds } from './review.js';
import { snapshots } from './reviewRead.js';
import { ScopeService } from './scopeService.js';
import {
  acceptScopeSuggestion,
  rejectScopeSuggestion,
  replaceScopeSuggestion,
  clearPendingProjects,
} from './suggestRepository.js';
import { visibleAsset } from './visibility.js';

export const uuid = z
  .string()
  .uuid()
  .transform((s) => s.toLowerCase());
export const decisionSchema = z
  .object({
    kind: z.enum(kinds),
    reviewVersion: z.string().min(1).max(200),
    action: z.enum(['assign', 'replace', 'accept', 'reject', 'defer', 'resume']),
    scopeId: uuid.optional(),
    suggestionId: uuid.optional(),
    expectedProjectId: uuid.optional(),
    reasonCode: z
      .enum(['confirmed_work', 'only_mentioned', 'shared_team', 'handover', 'insufficient_evidence', 'other'])
      .optional(),
  })
  .strict();
type Decision = z.infer<typeof decisionSchema>;
export class ReviewError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}
export async function decideScope(
  db: DatabaseAdapter,
  deps: MeetingNotesDeps,
  ws: string,
  actor: string,
  id: string,
  key: string,
  d: Decision,
) {
  const { kind, action, suggestionId, scopeId, expectedProjectId } = d;
  if (
    ['accept', 'reject', 'replace'].includes(action) !== !!suggestionId ||
    ['assign', 'replace'].includes(action) !== !!scopeId ||
    (expectedProjectId && (kind !== 'project' || !['assign', 'replace', 'accept'].includes(action)))
  )
    throw new ReviewError(422, 'INVALID_ACTION');
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['scope-automation:' + ws]);
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [id]);
  const member = await db.query('SELECT FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 FOR SHARE', [
    ws,
    actor,
  ]);
  if (!member.rows.length) throw new ReviewError(403, 'FORBIDDEN');
  const asset = await db.query(
    `SELECT FROM assets a JOIN v_mn_meeting v ON v.id=a.id AND v.workspace_id=$1
 WHERE a.workspace_id=$1 AND a.id=$2 AND ${visibleAsset('a')} FOR SHARE OF a`,
    [ws, id],
  );
  if (!asset.rows.length) throw new ReviewError(404, 'NOT_FOUND');
  const receipt = await db.query(
    `SELECT request=$4::jsonb AND meeting_id=$5 AS same,response FROM mn_scope_decisions
 WHERE workspace_id=$1 AND actor=$2 AND request_key=$3`,
    [ws, actor, key, JSON.stringify(d), id],
  );
  if (receipt.rows.length) {
    if (!receipt.rows[0].same) throw new ReviewError(409, 'IDEMPOTENCY_CONFLICT');
    return receipt.rows[0].response;
  }
  // Keep referenced assets visible through commit. Never take a write lock on a historical meeting.
  await db.query(
    `SELECT a.id FROM assets a WHERE a.workspace_id=$1 AND a.id IN (
  SELECT src.mid FROM mn_scope_suggestions g, LATERAL jsonb_array_elements(g.reasons) r,
  LATERAL jsonb_array_elements_text(r->'sources') src(mid)
  WHERE g.workspace_id=$1 AND g.meeting_id=$2 AND g.state='pending')
  ORDER BY a.id FOR SHARE OF a`,
    [ws, id],
  );
  const [row] = await snapshots(db, ws, id);
  if (!row) throw new ReviewError(404, 'NOT_FOUND');
  const review = reviewOf(row);
  const choice = review.suggestions.find((s) => s.id === suggestionId);
  if (suggestionId && !choice) {
    const previous = await db.query(
      `SELECT s.status,g.state FROM mn_scope_suggestions g JOIN mn_scopes s ON s.workspace_id=$1 AND s.id=g.scope_id
  WHERE g.workspace_id=$1 AND g.id=$2 AND g.meeting_id=$3`,
      [ws, suggestionId, id],
    );
    if (previous.rows[0]?.status === 'archived') throw new ReviewError(409, 'SCOPE_ARCHIVED');
    if (previous.rows.length && previous.rows[0].state !== 'pending') throw new ReviewError(409, 'NOT_PENDING');
    if (d.reviewVersion === review.reviewVersion) throw new ReviewError(422, 'INVALID_TARGET');
  }
  if (review.reviewVersion !== d.reviewVersion) throw new ReviewError(409, 'REVIEW_STALE');
  if ((choice && choice.kind !== kind) || (action === 'replace' && choice?.scopeId === scopeId))
    throw new ReviewError(422, 'INVALID_TARGET');
  const target = scopeId ?? (action === 'accept' ? choice?.scopeId : undefined);
  if (target) {
    const scope = (
      await db.query('SELECT kind,status FROM mn_scopes WHERE workspace_id=$1 AND id=$2 FOR NO KEY UPDATE', [
        ws,
        target,
      ])
    ).rows[0];
    if (scope?.kind !== kind || excluded(row, target)) throw new ReviewError(422, 'INVALID_TARGET');
    if (scope.status !== 'active') throw new ReviewError(409, 'SCOPE_ARCHIVED');
    const projects = row.bindings.filter((b) => b.kind === 'project');
    if (
      kind === 'project' &&
      (projects.length > 1 ||
        projects.some((b) => b.locked || (b.scopeId !== target && b.scopeId !== expectedProjectId)) ||
        (expectedProjectId && projects[0]?.scopeId !== expectedProjectId))
    )
      throw new ReviewError(409, 'PROJECT_CONFLICT');
  }
  if (
    !review.allowedActions.some((a) => a.kind === kind && a.action === action && a.suggestionId === suggestionId)
  )
    throw new ReviewError(422, 'INVALID_ACTION');
  const service = new ScopeService({ ...deps, db }, expectedProjectId);
  const pending = review.suggestions.find((s) => s.scopeId === target);
  if (action === 'reject') await rejectScopeSuggestion(db, ws, suggestionId!, actor);
  else if (action === 'replace') await replaceScopeSuggestion(db, service, ws, suggestionId!, actor, target!);
  else if (target) {
    if (pending) await acceptScopeSuggestion(db, service, ws, pending.id, actor);
    else {
      await service.bindMeeting(target, id, { workspaceId: ws, boundBy: actor, reason: 'review-assigned' });
      if (kind === 'project') await clearPendingProjects(db, ws, id);
    }
  }
  const decisionId = randomUUID();
  const stamp = fingerprint(row, kind);
  await db.query(
    `INSERT INTO mn_scope_decisions(id,workspace_id,meeting_id,actor,request_key,kind,action,request,before_bindings,evidence,fingerprint,response)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'{}')`,
    [
      decisionId,
      ws,
      id,
      actor,
      key,
      kind,
      action,
      JSON.stringify(d),
      JSON.stringify(row.bindings),
      JSON.stringify({
        suggestions: review.suggestions.filter((s) => s === choice || s === pending),
        sources: review.evidence,
      }),
      stamp,
    ],
  );
  const [after] = await snapshots(db, ws, id);
  if (!after) throw new ReviewError(404, 'NOT_FOUND');
  const { reviewVersion, bindings, deferredKinds } = reviewOf(after);
  const response = {
    decisionId,
    meetingId: id,
    action,
    reviewVersion,
    bindings,
    deferredKinds,
    feedback: 'disabled',
  };
  await db.query('UPDATE mn_scope_decisions SET response=$3 WHERE workspace_id=$1 AND id=$2', [
    ws,
    decisionId,
    JSON.stringify(response),
  ]);
  return response;
}
