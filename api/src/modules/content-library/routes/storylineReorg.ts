// ADR-006 阶段 2a：故事线重整——手动触发与变更日志读取（定时任务见 storylines/reorgScheduler.ts）
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { readReorgEvents, runRecordedReorg } from '../storylines/reorgJob.js';
import { knowledgeRequest } from './knowledge.js';

const MAX_EVENTS_IN_RESPONSE = 200;
const eventsQuery = z.object({
  workspaceId: z.string().uuid().optional(),
  days: z.coerce.number().int().min(1).max(366).default(7),
  limit: z.coerce.number().int().min(1).max(2000).default(500),
});

export function registerStorylineReorg(app: FastifyInstance) {
  app.post('/storylines/reorg/run', (req, reply) =>
    knowledgeRequest(req, reply, async (ws) => {
      const r = await runRecordedReorg(ws, 'manual');
      return {
        ...r,
        events: r.events.slice(0, MAX_EVENTS_IN_RESPONSE),
        truncated: r.events.length > MAX_EVENTS_IN_RESPONSE,
      };
    }),
  );
  app.get('/storylines/reorg/events', (req, reply) =>
    knowledgeRequest(req, reply, async (ws) => {
      const { days, limit } = eventsQuery.parse(req.query ?? {});
      return { events: await withWorkspaceTx(ws, (db) => readReorgEvents(db, ws, { days, limit })) };
    }),
  );
}
