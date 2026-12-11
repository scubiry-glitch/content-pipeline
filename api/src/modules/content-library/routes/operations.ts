import { readExternalSchedules, buildViewMeta } from '../../../kernel/index.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createEntry,
  renameConcept,
  setConceptMount,
  workspaceConcepts,
} from '../../../kernel/registry/index.js';
import { readRuns, runTasks } from '../operations/runs.js';
import { loadRoutingRules } from '../storylines/routingInputs.js';
import { inKnowledgeWorkspace } from './knowledge.js';

const selection = z.object({ workspaceId: z.string().uuid() }).strict();
const scoped = selection.extend({ scopeId: z.string().uuid().optional() });
const id = z.object({ id: z.string().uuid() });
const name = z.string().trim().min(1).max(250);
const concept = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('topic'), name }).strict(),
  z
    .object({
      kind: z.literal('axis'),
      axis: z.enum(['people', 'projects', 'knowledge']),
      parentId: z.string().uuid().optional(),
      name,
    })
    .strict(),
]);
const readOnly = 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY';
export function registerOperations(app: FastifyInstance) {
  app.get('/scheduler/overview', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    if (!req.auth?.user.isSuperAdmin) return reply.code(403).send({ message: '全局调度需要超级管理员权限' });
    const result = await readExternalSchedules();
    return { ...result, meta: buildViewMeta([], { forceDegraded: result.errors.length > 0 }) };
  });
  app.get('/runs', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      const q = selection
        .partial()
        .extend({
          days: z.coerce.number().int().min(1).max(366).default(30),
          offset: z.coerce.number().int().min(0).max(2147483647).default(0),
          limit: z.coerce.number().int().min(1).max(200).default(50),
          task: z.enum(runTasks).optional(),
          status: z.enum(['running', 'succeeded', 'partial', 'failed']).optional(),
        })
        .parse(req.query);
      await db.query(readOnly);
      return readRuns(db, ws, q);
    }),
  );
  app.get('/concepts', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      selection.partial().parse(req.query);
      await db.query(readOnly);
      return { ...(await workspaceConcepts(db, ws)), rules: (await loadRoutingRules(db, ws)).rules };
    }),
  );
  app.post('/concepts', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      selection.parse(req.query);
      const entry = await createEntry(db, ws, { ...concept.parse(req.body), state: 'confirmed' });
      return { id: entry.id, name: entry.name };
    }),
  );
  app.patch('/concepts/:id', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      selection.parse(req.query);
      const entry = await renameConcept(
        db,
        ws,
        id.parse(req.params).id,
        z.object({ name }).strict().parse(req.body).name,
      );
      return entry && { id: entry.id, name: entry.name };
    }),
  );
  app.patch('/concepts/:id/mounts', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      selection.parse(req.query);
      const { nodeId, active } = z
        .object({ nodeId: z.string().uuid(), active: z.boolean() })
        .strict()
        .parse(req.body);
      const mount = await setConceptMount(db, ws, id.parse(req.params).id, nodeId, active);
      return mount && { topicId: mount.topic_id, nodeId: mount.node_id, active };
    }),
  );
  app.patch('/documents/:id/pin', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      const { scopeId } = scoped.parse(req.query);
      const { pinned } = z.object({ pinned: z.boolean() }).strict().parse(req.body);
      const target = z.object({ id: z.string().min(1).max(500) }).parse(req.params).id;
      return (
        await db.query(
          `UPDATE assets a SET pinned=$3,is_pinned=false WHERE a.workspace_id=$1 AND a.id=$2
      AND a.confidentiality='public' AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE
      AND EXISTS(SELECT 1 FROM content_document_candidates c WHERE (c.workspace_id,c.asset_id)=(a.workspace_id,a.id) AND c.facts_state='cited')
      AND ($4::uuid IS NULL OR (a.metadata->>'scopeId'=($4::uuid)::text AND EXISTS(SELECT 1 FROM mn_scopes WHERE workspace_id=$1 AND id=$4)))
      RETURNING a.id,a.pinned`,
          [ws, target, pinned, scopeId ?? null],
        )
      ).rows[0];
    }),
  );
}
