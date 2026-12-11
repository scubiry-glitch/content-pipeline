import type { FastifyInstance } from 'fastify';
import { authenticate } from '../../../middleware/auth.js';
import { requireWorkspaceId, withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { buildArchiveOverview, readArchiveWatcher, readLocalArchive } from '../ingest/archiveOverview.js';

export function registerArchiveRoutes(app: FastifyInstance) {
  app.get('/archive/status', { preHandler: authenticate }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!request.auth?.user.isSuperAdmin) return reply.code(403).send({ message: '会议原件运行状况需要超级管理员权限' });
    const workspaceId = requireWorkspaceId(request, reply);
    if (!workspaceId) return;
    const [local, watcher] = await Promise.all([readLocalArchive(), readArchiveWatcher()]);
    const result = await withWorkspaceTx(workspaceId, async db => {
      await db.query('SET TRANSACTION READ ONLY');
      return buildArchiveOverview(db, workspaceId, local);
    });
    return { ...result, watcher };
  });
}
