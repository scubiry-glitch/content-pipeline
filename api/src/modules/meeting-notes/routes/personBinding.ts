// api/src/modules/meeting-notes/routes/personBinding.ts
// 「我在花名册里是谁」：登录账号在当前工作区绑定一个 mn_people 人物（GET/PUT /me/person）。
// 绑定按 (workspace_id, user_id) 存储；API Key 没有账号身份，不能绑定。
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../../../middleware/auth.js';
import { currentWorkspaceId, NO_WORKSPACE_SENTINEL } from '../../../kernel/workspace/index.js';
import { buildViewMeta } from '../../../kernel/contracts/index.js';
import { getBoundPerson, setBoundPerson, type BoundPerson } from '../review/personBindingService.js';
import type { MeetingNotesRouteCtx } from './context.js';

export function registerPersonBindingRoutes(fastify: FastifyInstance, { engine }: MeetingNotesRouteCtx): void {
  function identity(request: { auth?: { user?: { id: string }; via?: string } }, reply: { code(c: number): { send(body: unknown): unknown } }) {
    const userId = request.auth?.user?.id;
    if (!userId || userId === 'api-key') {
      reply.code(403).send({ error: 'Forbidden', code: 'LOGIN_REQUIRED', message: '请用登录账号使用此功能' });
      return null;
    }
    const workspaceId = currentWorkspaceId(request as never);
    if (!workspaceId || workspaceId === NO_WORKSPACE_SENTINEL) {
      reply.code(403).send({ error: 'Forbidden', code: 'WORKSPACE_REQUIRED', message: '请先选择工作区' });
      return null;
    }
    return { userId, workspaceId };
  }
  const respond = (person: BoundPerson | null) => ({
    data: person,
    meta: buildViewMeta(person ? [{ created_at: person.createdAt }] : []),
  });

  /** GET /me/person · 当前工作区绑定的花名册人物；未绑定 data=null */
  fastify.get('/me/person', { preHandler: authenticate }, async (request, reply) => {
    const who = identity(request, reply);
    if (!who) return;
    reply.header('cache-control', 'no-store');
    return respond(await getBoundPerson(engine.deps.db, who.workspaceId, who.userId));
  });

  /** PUT /me/person · Body { personId } 绑定本工作区人物；{ personId: null } 解除 */
  fastify.put('/me/person', { preHandler: authenticate }, async (request, reply) => {
    const who = identity(request, reply);
    if (!who) return;
    let personId: string | null;
    try {
      ({ personId } = z.object({ personId: z.string().uuid().nullable() }).strict().parse(request.body));
    } catch {
      return reply.code(400).send({ error: 'Bad Request', code: 'INVALID_PERSON_ID', message: 'personId 必须是人物 ID 或 null' });
    }
    try {
      const person = await setBoundPerson(engine.deps.db, who.workspaceId, who.userId, personId);
      reply.header('cache-control', 'no-store');
      return respond(person);
    } catch (err) {
      if ((err as { code?: string }).code === 'PERSON_NOT_IN_WORKSPACE') {
        return reply.code(404).send({ error: 'Not Found', code: 'PERSON_NOT_IN_WORKSPACE', message: '该人物不在当前工作区的花名册里' });
      }
      throw err;
    }
  });
}
