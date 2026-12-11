import type { FastifyInstance } from 'fastify';
import { authenticate } from '../../../middleware/auth.js';
import { requireWorkspaceId, withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { buildArchiveOverview, readArchiveWatcher, readLocalArchive, readMeetingBridge } from '../ingest/archiveOverview.js';

export function registerArchiveRoutes(app: FastifyInstance) {
  app.get('/archive/status', { preHandler: authenticate }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!request.auth?.user.isSuperAdmin) return reply.code(403).send({ message: '会议原件运行状况需要超级管理员权限' });
    const workspaceId = requireWorkspaceId(request, reply);
    if (!workspaceId) return;
    const result = await withWorkspaceTx(workspaceId, async db => {
      await db.query('SET TRANSACTION READ ONLY');
      const slug = (await db.query('SELECT slug FROM workspaces WHERE id=$1', [workspaceId])).rows[0]?.slug;
      if (slug !== 'default' && slug !== '99wiki') return { configured: false, message: '此工作区尚未配置原件来源' };
      const [local, watcher, bridge] = await Promise.all([readLocalArchive(slug), readArchiveWatcher(slug), readMeetingBridge(slug)]);
      const overview = await buildArchiveOverview(db, workspaceId, local);
      return { ...overview, watcher, bridge, directory: slug === '99wiki' ? overview.directory.replace('/Weekly/会议档案', '/Weekly/99wiki/会议档案') : overview.directory };
    });
    return result;
  });
}
