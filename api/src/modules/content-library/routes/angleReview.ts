import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { exchangeTarget } from '../../../config/meetingExchange.js';
import { evaluateEgressGate } from '../../../kernel/egress/index.js';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { runContentModelJob } from '../model/jobs.js';
import { applyReview, prepareReview } from '../storylines/angleReview.js';
import { lastingAngles } from '../storylines/lastingAngles.js';
import type { LLMAdapter } from '../types.js';
import { loadKnowledgeProjection } from '../views/projection.js';
import { reviewEnabled } from '../views/storylineAngles.js';
import { trackEvidence } from '../views/storylinePerspectives.js';
import { knowledgeRequest } from './knowledge.js';

const query = z.object({ workspaceId: z.string().uuid(), scopeId: z.string().uuid().optional() }).strict();
const approval = z
  .object({ confirmed: z.literal(true), revision: z.string().regex(/^[a-f0-9]{64}$/) })
  .strict();

export function registerAngleReview(app: FastifyInstance, provider?: LLMAdapter) {
  app.post('/storylines/angles/review', (req, reply) =>
    knowledgeRequest(req, reply, async (ws) => {
      const actor = req.auth?.user?.id;
      if (!actor || req.auth?.via === 'api-key' || exchangeTarget())
        return reply.code(403).send({ message: '当前环境不可调用视角复核' });
      const scope = query.parse(req.query).scopeId ?? null;
      const { revision } = approval.parse(req.body);
      const read = () =>
        withWorkspaceTx(ws, async (db) => {
          await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
          if (
            scope &&
            !(await db.query('SELECT 1 FROM mn_scopes WHERE workspace_id=$1 AND id=$2', [ws, scope])).rows
              .length
          )
            return;
          const p = await loadKnowledgeProjection(db, ws, scope);
          const { tracks } = await trackEvidence(db, ws, scope, p);
          const review = prepareReview(ws, scope, lastingAngles(ws, scope, tracks));
          if (!review || review.input.revision !== revision) return;
          return { review, enabled: await reviewEnabled(db, ws), meta: p.meta(p.nodes) };
        });
      const changed = () => reply.code(409).send({ message: '视角依据已变化，请刷新预览' });
      const snapshot = await read();
      if (!snapshot) return changed();
      if (!snapshot.enabled) return { data: { status: 'disabled' }, meta: snapshot.meta };
      const { review } = snapshot;
      const ids = new Set(
        review.candidates.flatMap((a) => a.matches.slice(0, 12).map((m) => m.citation!.meetingId)),
      );
      const gate = await withWorkspaceTx(ws, (db) =>
        evaluateEgressGate(db, {
          workspaceId: ws,
          channel: 'document_enrichment',
          destination: 'content_library/angle-review',
          items: [...ids].map((id) => ({ id, confidentiality: 'secret' })),
          payloadSummary: review.input.prompt,
          actorId: actor,
          humanConfirmed: true,
          confirmedBy: actor,
          confirmationReason: '确认发送本次图谱候选与事实节选',
        }),
      );
      if (!gate.allowed || !gate.auditId) return reply.code(403).send({ message: '视角复核未通过外发检查' });
      const result = await runContentModelJob(review.input, {
        provider,
        validate: (raw) => {
          applyReview(review, raw);
        },
      });
      const current = await read();
      if (!current) return changed();
      return { data: { status: result.status }, meta: current.meta };
    }),
  );
}
