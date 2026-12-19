import { registerIndexPlans } from './indexPlans.js';
import { registerAngleStoryActions } from './angleStoryActions.js';
import { registerAngleReview } from './angleReview.js';
import type { LLMAdapter } from '../types.js';
import { buildViewMeta } from '../../../kernel/contracts/index.js';
import { routeImpact } from '../views/routeImpact.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { inKnowledgeWorkspace } from './knowledge.js';
import {
  angleId,
  saveIndex,
  loadTabs,
  changeTabs,
  saveTabs,
  tabAction,
} from '../storylines/anglePreferences.js';
import { loadBaseProjection, loadKnowledgeProjection } from '../views/projection.js';
import { angleCatalog, angleModel } from '../views/storylineAngles.js';
import { indexState } from '../views/storylinePerspectives.js';

const query = z.object({ workspaceId: z.string().uuid(), scopeId: z.string().uuid().optional() }).strict();
export function registerAngleRoutes(app: FastifyInstance, provider?: LLMAdapter) {
  registerAngleReview(app, provider);
  registerAngleStoryActions(app, provider);
  registerIndexPlans(app, provider);
  app.get('/storylines/angles', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      const actor = req.auth?.user?.id;
      if (!actor || req.auth?.via === 'api-key') return reply.code(403).send({ message: '需要个人身份' });
      const { scopeId, current, nav } = query
        .partial({ workspaceId: true })
        .extend({ current: angleId.optional(), nav: z.literal('1').optional() })
        .parse(req.query);
      const scope = scopeId ?? null;
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      if (
        scope &&
        !(await db.query('SELECT 1 FROM mn_scopes WHERE workspace_id=$1 AND id=$2', [ws, scope])).rows.length
      )
        return;
      const state = await loadTabs(db, ws, scope, actor);
      // Do not compute the entire graph again on a normal visit with no pinned tabs.
      if (nav && !current && !state.prefs.pins.length)
        return {
          data: { revision: state.revision, pins: [], groups: [], suggestions: [] },
          meta: buildViewMeta([]),
        };
      const p = await loadBaseProjection(db, ws, scope);
      return angleCatalog(db, ws, scope, p, state, current, provider);
    }),
  );
  app.get('/storylines/route-impact', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      const q = query
        .partial({ workspaceId: true })
        .extend({
          offset: z.coerce.number().int().min(0).max(2147483647).default(0),
          priority: z.coerce.number().int().min(-1000000).max(1000000).optional(),
          rule: z.string().min(1).max(250).optional(),
          line: z.string().min(1).max(1024).optional(),
        })
        .strict()
        .refine((q) => q.priority === undefined || !!q.rule)
        .parse(req.query);
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      if (
        q.scopeId &&
        !(await db.query('SELECT 1 FROM mn_scopes WHERE workspace_id=$1 AND id=$2', [ws, q.scopeId])).rows
          .length
      )
        return;
      return routeImpact(db, ws, q.scopeId ?? null, q.rule, q.line, q.offset, q.priority);
    }),
  );

  app.patch('/storylines/angles', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      const actor = req.auth?.user?.id;
      if (!actor || req.auth?.via === 'api-key') return reply.code(403).send({ message: '需要个人身份' });
      const scope = query.parse(req.query).scopeId ?? null;
      const { revision, action } = z
        .object({ revision: z.number().int().nonnegative(), action: tabAction })
        .strict()
        .parse(req.body);
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      if (
        scope &&
        !(await db.query('SELECT 1 FROM mn_scopes WHERE workspace_id=$1 AND id=$2', [ws, scope])).rows.length
      )
        return;
      const current = await loadTabs(db, ws, scope, actor);
      if (current.revision !== revision) return reply.code(409).send({ message: '页签已变化，请刷新' });
      const p = await loadBaseProjection(db, ws, scope);
      if (action.action !== 'close' && !current.prefs.bundles?.[action.id]) {
        const { angles } = await angleModel(
          db,
          ws,
          scope,
          p,
          new Set([action.id]),
          provider,
          current.prefs.edits,
        );
        const a = angles.find((x) => x.id === action.id);
        if (!a || (action.action === 'ignore' && action.version !== a.version)) return;
      }
      const prefs = changeTabs(current.prefs, action);
      const saved = await saveTabs(db, ws, scope, actor, prefs, revision);
      if (!saved) return reply.code(409).send({ message: '页签已变化，请刷新' });
      return { data: { revision: saved }, meta: p.meta([]) };
    }).catch((err) => {
      if (err.code === '40001') return reply.code(409).send({ message: '页签已变化，请刷新' });
      throw err;
    }),
  );
  app.patch('/storylines/index-choice', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      const role = req.auth?.workspace?.role;
      if (role !== 'owner' && role !== 'admin')
        return reply.code(403).send({ message: '需要工作区管理权限' });
      const scope = query.parse(req.query).scopeId ?? null;
      const { key, indexed } = z
        .object({ key: z.string().min(1).max(200), indexed: z.boolean() })
        .strict()
        .parse(req.body);
      if (
        scope &&
        !(await db.query('SELECT 1 FROM mn_scopes WHERE workspace_id=$1 AND id=$2', [ws, scope])).rows.length
      )
        return;
      const p = await loadKnowledgeProjection(db, ws, scope);
      const line = p.lines.find((l) => l.key === key);
      if (!line) return;
      const before = await indexState(db, ws, scope, p);
      if (before.get(key)?.indexed !== indexed)
        await saveIndex(db, ws, scope, key, indexed, req.auth!.user.id);
      return { data: { key, indexed }, meta: p.meta(line.members) };
    }),
  );
}
