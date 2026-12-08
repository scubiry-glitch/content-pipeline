import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { currentWorkspaceId, NO_WORKSPACE_SENTINEL } from '../../kernel/workspace/index.js';
import { EgressBlockedError } from '../../kernel/egress/index.js';
import type { DatabaseAdapter } from '../../modules/ceo/types.js';
import type { PlanningBundle } from '../../modules/ceo/planning/types.js';
import { pushDailyFocusToFeishu } from '../../modules/ceo/planning/feishuPush.js';
import {
  boundDestinations,
  DailyPushError,
  destinationRef,
  readPushRefs,
  refSettings,
  resolveDailyDestination,
  savePushRefs,
} from '../../modules/ceo/planning/dailyPushSettings.js';
import { budgetedModel } from './dailyFocus.js';

const scope = z.string().uuid().nullable().optional();
const workspace = z.object({ workspaceId: z.string().uuid() }).strict();
const send = workspace
  .partial()
  .extend({
    scopeId: scope,
    destinationRef: destinationRef.nullable().optional(),
    chatId: z.string().max(160).nullable().optional(),
    webhookUrl: z.string().url().max(2048).nullable().optional(),
    destinationLabel: z.string().max(200).nullable().optional(),
    expectedRef: destinationRef.optional(),
    confirmationHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    useModelReport: z.boolean().optional(),
    dryRun: z.boolean().optional(),
    humanConfirmed: z.boolean().optional(),
    confirmationReason: z.string().trim().max(500).nullable().optional(),
  })
  .strict();
export function registerDailyPush(
  app: FastifyInstance,
  db: DatabaseAdapter,
  read: (ws: string, scope: string | null) => Promise<PlanningBundle | undefined>,
  fetchFn?: typeof fetch,
) {
  async function settings(ws: string, canEdit: boolean) {
    const local = boundDestinations(ws),
      refs = await readPushRefs(db, ws);
    const effective = resolveDailyDestination(local, refs);
    return {
      ...refs,
      canEdit,
      destinations: [...local.keys()].sort(),
      effective: effective ? { ref: effective.ref, source: effective.source } : null,
    };
  }
  app.get('/ceo/planning/push/settings', async (req, reply) => {
    const q = workspace.safeParse(req.query),
      ws = currentWorkspaceId(req),
      role = req.auth?.workspace?.role;
    if (!q.success) return reply.code(400).send({ message: '请检查工作区' });
    if (!ws || ws !== q.data.workspaceId || ws === NO_WORKSPACE_SENTINEL)
      return reply.code(403).send({ message: '工作区不可见' });
    try {
      return await settings(ws, role === 'owner' || role === 'admin');
    } catch (e) {
      if (e instanceof DailyPushError) return reply.code(e.status).send({ message: e.message });
      throw e;
    }
  });
  app.put('/ceo/planning/push/settings', async (req, reply) => {
    const q = workspace.safeParse(req.query),
      body = refSettings.safeParse(req.body),
      ws = currentWorkspaceId(req),
      role = req.auth?.workspace?.role;
    if (!q.success || !body.success) return reply.code(400).send({ message: '请检查日报目的地引用' });
    if (
      !ws ||
      ws !== q.data.workspaceId ||
      ws === NO_WORKSPACE_SENTINEL ||
      (role !== 'owner' && role !== 'admin')
    )
      return reply.code(403).send({ message: '需要当前工作区管理员权限' });
    try {
      await savePushRefs(db, ws, body.data, boundDestinations(ws));
      return await settings(ws, true);
    } catch (e) {
      if (e instanceof DailyPushError) return reply.code(e.status).send({ message: e.message });
      throw e;
    }
  });
  app.post('/ceo/planning/push/feishu', async (req, reply) => {
    const ws = currentWorkspaceId(req),
      body = send.safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ message: '请检查日报请求' });
    if (!ws || ws === NO_WORKSPACE_SENTINEL || (body.data.workspaceId && body.data.workspaceId !== ws))
      return reply.code(403).send({ message: '工作区不可见' });
    const scopeId = body.data.scopeId ?? null;
    const bundle = await read(ws, scopeId);
    if (!bundle) return reply.code(404).send({ message: '此范围不可见' });
    const actor = req.auth?.user?.id;
    try {
      return await pushDailyFocusToFeishu(db, {
        ...body.data,
        workspaceId: ws,
        bundle,
        fetchFn,
        actorId: actor,
        reportModel: body.data.useModelReport ? budgetedModel(ws, scopeId) : undefined,
        confirmedBy: body.data.humanConfirmed ? actor : null,
        appBaseUrl: process.env.APP_BASE_URL,
      });
    } catch (e) {
      if (e instanceof DailyPushError) return reply.code(e.status).send({ message: e.message });
      if (e instanceof EgressBlockedError)
        return reply.code(403).send({ code: e.code, message: e.message, gate: e.gate });
      throw e;
    }
  });
}
