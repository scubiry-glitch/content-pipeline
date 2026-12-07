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

const nodeName = z.string().trim().min(1).max(250);
const nodeInput = z.object({
  name: nodeName, kind: z.enum(['domain','capability','concept']),
  parentId: z.string().uuid().optional(), sourceAssetId: z.string().min(1).max(50).optional(),
});

export async function knowledgeRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);
  app.get('/taxonomy/nodes', (req, reply) => inKnowledgeWorkspace(req, reply, listNodes));
  app.post('/taxonomy/nodes', (req, reply) => inKnowledgeWorkspace(req, reply,
    (db, ws) => createNode(db, ws, nodeInput.parse(req.body))));
  app.patch<{ Params: { id: string } }>('/taxonomy/nodes/:id', (req, reply) => inKnowledgeWorkspace(req, reply,
    (db, ws) => renameNode(db, ws, req.params.id, z.object({ name: nodeName }).parse(req.body).name)));
  app.patch<{ Params: { id: string } }>('/documents/:id/pin', (req, reply) => inKnowledgeWorkspace(req, reply,
    (db, ws) => setDocumentPin(db, ws, req.params.id, z.object({ pinned: z.boolean() }).parse(req.body).pinned)));
}
