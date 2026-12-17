import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../../../middleware/auth.js';
import { requireWorkspaceId, withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { visibleMeeting, visibleAsset } from '../scope/visibility.js';
import { ScopeService } from '../scope/scopeService.js';
import { SuggestionError, clearPendingProjects } from '../scope/suggestRepository.js';
import type { MeetingNotesRouteCtx } from './context.js';

const uuid = z
  .string()
  .uuid()
  .transform((x) => x.toLowerCase());
export function registerBindings(app: FastifyInstance, { engine }: MeetingNotesRouteCtx) {
  const db = engine.deps.db;
  const transaction = db.withWorkspace ?? withWorkspaceTx;
  for (const method of ['POST', 'DELETE'] as const) {
    app.route({
      method,
      url: method === 'POST' ? '/scopes/:id/bindings' : '/scopes/:id/bindings/:meetingId',
      preHandler: authenticate,
      async handler(req, reply) {
        const ws = requireWorkspaceId(req, reply);
        if (!ws) return reply;
        try {
          const { id } = z.object({ id: uuid }).parse(req.params);
          const { meetingId, reason, expectedProjectId } = z
            .object({ meetingId: uuid, reason: z.string().optional(), expectedProjectId: uuid.optional() })
            .parse(method === 'POST' ? req.body : req.params);
          const actor = uuid.parse(req.auth?.user.id);
          return await transaction(ws, async (tx) => {
            await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['scope-automation:' + ws]);
            await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [meetingId]);
            const scope = (
              await tx.query(
                `SELECT s.kind,s.status,s.metadata->>'locked' AS locked FROM mn_scopes s
       JOIN assets a ON a.workspace_id=$1 AND a.id=$3::text
       WHERE s.workspace_id=$1 AND s.id=$2 AND ${visibleMeeting('$3')} FOR UPDATE OF s,a`,
                [ws, id, meetingId],
              )
            ).rows[0];
            if (!scope) throw new SuggestionError('NOT_FOUND', '会议或分组不可用');
            if (scope.locked === 'true') throw new SuggestionError('PROJECT_CONFLICT', '分组已锁定');
            if (method === 'DELETE') {
              const removed = await tx.query(
                'DELETE FROM mn_scope_members WHERE workspace_id=$1 AND scope_id=$2 AND meeting_id=$3 RETURNING scope_id',
                [ws, id, meetingId],
              );
              if (!removed.rows.length) throw new SuggestionError('NOT_FOUND', '绑定不存在');
            } else {
              if (scope.status !== 'active') throw new SuggestionError('SCOPE_ARCHIVED', '分组已归档');
              if (scope.kind === 'topic') {
                await new ScopeService({ ...engine.deps, db: tx }).bindTopic(ws, id, meetingId, actor, reason);
              } else {
                const service = new ScopeService({ ...engine.deps, db: tx }, expectedProjectId);
                await service.bindMeeting(id, meetingId, {
                  workspaceId: ws,
                  boundBy: actor,
                  reason: 'review-assigned',
                });
                await tx.query(
                  `UPDATE mn_scope_suggestions SET state='accepted',decided_by=$4,decided_at=now(),updated_at=now()
         WHERE workspace_id=$1 AND scope_id=$2 AND meeting_id=$3 AND state='pending'`,
                  [ws, id, meetingId, actor],
                );
                if (scope.kind === 'project') await clearPendingProjects(tx, ws, meetingId);
              }
            }
            await tx.query(
              `INSERT INTO mn_scope_tag_events(workspace_id,scope_id,meeting_id,event,evidence)
       VALUES($1,$2,$3,$4,$5)`,
              [ws, id, meetingId, method === 'DELETE' ? 'excluded' : 'manual', JSON.stringify({ actor, reason })],
            );
            await tx.query(
              "UPDATE mn_scopes SET dirty_at=now(),dirty_reason='manual binding' WHERE workspace_id=$1 AND id=$2",
              [ws, id],
            );
            return { success: true };
          });
        } catch (err) {
          if (err instanceof z.ZodError) return reply.code(400).send({ error: '参数非法' });
          if (err instanceof SuggestionError)
            return reply
              .code(err.code === 'NOT_FOUND' ? 404 : err.code === 'INVALID_TARGET' ? 422 : 409)
              .send({ code: err.code, message: err.message });
          throw err;
        }
      },
    });
  }
  app.get('/scopes/:id/meetings', { preHandler: authenticate }, async (req, reply) => {
    const ws = requireWorkspaceId(req, reply);
    if (!ws) return reply;
    reply.header('Cache-Control', 'no-store');
    const { rows: items } = await db.query(
      `SELECT a.id,coalesce(a.title,a.metadata->>'title','Untitled') title,
   a.metadata->>'meeting_kind' meeting_kind,coalesce(a.metadata->>'occurred_at',a.metadata->'analysis'->>'date') occurred_at,
   a.created_at,false archived FROM mn_scope_members b JOIN assets a ON a.workspace_id=$1 AND a.id=b.meeting_id::text
   JOIN mn_scopes s ON s.id=b.scope_id AND s.workspace_id=$1
   WHERE b.workspace_id=$1 AND b.scope_id=$2 AND ${visibleMeeting('b.meeting_id')} AND ${visibleAsset('a')}
   ORDER BY coalesce(a.metadata->>'occurred_at',a.metadata->'analysis'->>'date',a.created_at::text) DESC`,
      [ws, (req.params as { id: string }).id],
    );
    return { items, meetingIds: items.map((m) => m.id) };
  });
  app.get('/meetings/:id/scope-bindings', { preHandler: authenticate }, async (req, reply) => {
    const ws = requireWorkspaceId(req, reply);
    if (!ws) return reply;
    reply.header('Cache-Control', 'no-store');
    const { rows: items } = await db.query(
      `SELECT s.id AS "scopeId",s.kind,s.name,s.slug,b.bound_at FROM mn_scope_members b
    JOIN mn_scopes s ON s.id=b.scope_id AND s.workspace_id=$1 AND s.status='active'
    WHERE b.workspace_id=$1 AND b.meeting_id::text=$2 AND ${visibleMeeting('b.meeting_id')} ORDER BY b.bound_at DESC`,
      [ws, (req.params as { id: string }).id],
    );
    return { items };
  });
}
