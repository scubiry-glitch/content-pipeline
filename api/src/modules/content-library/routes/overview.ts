import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { readKnowledgeOverview, readQcSnapshot } from '../views/overview.js';
import { inKnowledgeWorkspace } from './knowledge.js';

const workspaceQuery = z.object({ workspaceId: z.string().uuid().optional() }).strict();

export function registerOverview(app: FastifyInstance) {
  // 质检不依赖图谱，可独立呈现和重试。两个接口均使用会话工作区、只读事务及 no-store。
  app.get('/overview', (req, reply) => inKnowledgeWorkspace(req, reply, async (db, ws) => {
    workspaceQuery.parse(req.query);
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return readKnowledgeOverview(db, ws);
  }));
  app.get('/overview/qc', (req, reply) => inKnowledgeWorkspace(req, reply, async (db, ws) => {
    workspaceQuery.parse(req.query);
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return readQcSnapshot(db, ws);
  }));
}
