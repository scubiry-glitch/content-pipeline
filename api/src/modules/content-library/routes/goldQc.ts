import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { inKnowledgeWorkspace } from './knowledge.js';
import {
  deleteGoldStandard,
  getQcHistoryReport,
  listGoldStandards,
  upsertGoldStandard,
} from '../qc/goldStandards.js';

const standard = z
  .object({
    kind: z.enum(['document', 'storyline', 'synthesis']),
    targetId: z.string().trim().min(1).max(200),
    title: z.string().trim().min(1).max(250),
    expectedScore: z.number().min(0).max(5).nullable().optional(),
    expectedTier: z.enum(['high', 'mid', 'low']).nullable().optional(),
    rubricNotes: z.string().max(1000).nullable().optional(),
    tags: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  })
  .strict();

export function registerGoldQc(app: FastifyInstance) {
  app.get('/qc/history', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      const { days } = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) }).parse(req.query);
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      return getQcHistoryReport(db, ws, days);
    }),
  );
  app.get('/qc/gold-standards', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      return listGoldStandards(db, ws);
    }),
  );
  app.post('/qc/gold-standards', (req, reply) =>
    inKnowledgeWorkspace(req, reply, (db, ws) =>
      upsertGoldStandard(db, ws, { ...standard.parse(req.body), createdBy: req.auth?.user?.id ?? 'manual' }),
    ),
  );
  app.delete<{ Params: { id: string } }>('/qc/gold-standards/:id', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) =>
      (await deleteGoldStandard(db, ws, z.string().uuid().parse(req.params.id))) ? { ok: true } : undefined,
    ),
  );
}
