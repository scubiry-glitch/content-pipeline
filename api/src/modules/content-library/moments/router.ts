import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { buildViewMeta } from '../../../kernel/contracts/index.js';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { authenticate } from '../../../middleware/auth.js';
import { listMoments, readMomentImage } from './repository.js';
import type { MomentDb } from './types.js';

const workspace = z.object({ workspaceId: z.string().uuid().optional() }).strict();
const selection = z.union([
  workspace.extend({ sourceType: z.enum(['meeting', 'document']), sourceId: z.string().trim().min(1).max(50) }),
  workspace,
]);
const cardId = z.object({ id: z.string().uuid() });

async function readInWorkspace<T>(
  req: FastifyRequest,
  reply: FastifyReply,
  read: (db: MomentDb, ws: string) => Promise<T>,
) {
  reply.header('cache-control', 'no-store');
  const ws = req.auth?.workspace?.id;
  const expected = (req.query as { workspaceId?: string }).workspaceId;
  if (!ws || (expected && expected !== ws)) return reply.code(403).send({ message: '当前工作区不可用' });
  try {
    return await withWorkspaceTx(ws, db => read(db, ws));
  } catch (error) {
    if (error instanceof z.ZodError) return reply.code(400).send({ message: '请求参数无效' });
    throw error;
  }
}

export async function momentRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);
  app.get('/', (req, reply) => readInWorkspace(req, reply, async (db, ws) => {
    const query = selection.parse(req.query);
    const items = await listMoments(db, ws, 'sourceType' in query ? query : undefined);
    return { items, meta: buildViewMeta(items.map(item => ({ created_at: item.createdAt }))) };
  }));
  app.get('/:id/image', (req, reply) => readInWorkspace(req, reply, async (db, ws) => {
    workspace.parse(req.query);
    const { id } = cardId.parse(req.params);
    const art = await readMomentImage(db, ws, id);
    return {
      image: art?.image ?? null,
      meta: buildViewMeta(art ? [{ created_at: art.createdAt }] : []),
    };
  }));
}
