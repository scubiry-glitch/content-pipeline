import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { authenticate } from '../../../middleware/auth.js';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { createNode, listNodes, renameNode, setDocumentPin } from '../taxonomy/nodes.js';

export async function inKnowledgeWorkspace<T>(req: FastifyRequest, reply: FastifyReply,
  run: (db: PoolClient, workspaceId: string) => Promise<T>) {
  const workspaceId = req.auth?.workspace?.id;
  if (!workspaceId) return reply.code(403).send({ message: '请选择工作区' });
  try {
    const result = await withWorkspaceTx(workspaceId, db => run(db, workspaceId));
    if (result === undefined) return reply.code(404).send({ message: '记录不存在' });
    return result;
  } catch (err) {
    if (err instanceof z.ZodError) return reply.code(400).send({ message: '请求参数无效', issues: err.issues });
    const code = (err as { code?: string }).code;
    if (code === '23505') return reply.code(409).send({ message: '记录已存在' });
    if (['23503','23514','22P02'].includes(code ?? '')) return reply.code(400).send({ message: '无效的层级、文档或标识符' });
    throw err;
  }
}

import { addFacet, listFacets, decideReview, listReviews } from '../facets/repository.js';

const nodeName = z.string().trim().min(1).max(250);
const facetKind = z.enum(['program','city','party']);
const facetQuery = z.object({ kind: facetKind.optional(), value: nodeName.optional(), assetId: z.string().optional() });
const nodeInput = z.object({
  name: nodeName, kind: z.enum(['domain','capability','concept']),
  parentId: z.string().uuid().optional(), sourceAssetId: z.string().min(1).max(50).optional(),
});

export async function knowledgeRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);
  app.get('/facets', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const q = facetQuery.parse(req.query);
    return listFacets(db, ws, q.assetId, q.kind, q.value);
  }));
  app.post<{ Params: { id: string } }>('/documents/:id/facets', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const facet = z.object({ kind: facetKind, value: nodeName }).parse(req.body);
    return addFacet(db, ws, req.params.id, facet.kind, facet.value);
  }));
  app.get('/entity-reviews', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const q = z.object({ status: z.enum(['pending','confirmed','rejected']).default('pending') }).parse(req.query);
    return listReviews(db, ws, q.status);
  }));
  app.patch<{ Params: { id: string } }>('/entity-reviews/:id', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const { status } = z.object({ status: z.enum(['confirmed','rejected']) }).parse(req.body);
    return decideReview(db, ws, req.params.id, status);
  }));
  app.get('/taxonomy/nodes', (req, reply) => inKnowledgeWorkspace(req, reply, listNodes));
  app.post('/taxonomy/nodes', (req, reply) => inKnowledgeWorkspace(req, reply,
    (db, ws) => createNode(db, ws, nodeInput.parse(req.body))));
  app.patch<{ Params: { id: string } }>('/taxonomy/nodes/:id', (req, reply) => inKnowledgeWorkspace(req, reply,
    (db, ws) => renameNode(db, ws, req.params.id, z.object({ name: nodeName }).parse(req.body).name)));
  app.patch<{ Params: { id: string } }>('/documents/:id/pin', (req, reply) => inKnowledgeWorkspace(req, reply,
    (db, ws) => setDocumentPin(db, ws, req.params.id, z.object({ pinned: z.boolean() }).parse(req.body).pinned)));
}
