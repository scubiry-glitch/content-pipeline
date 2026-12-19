import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { exchangeTarget } from '../../../config/meetingExchange.js';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { askFailure, askOnce, passAskEgress } from './knowledgeAsk.js';
import { rankReadings, type Reading } from '../storylines/readingQuality.js';
import { readingPrompt, readingRevision, reviewPacket, verifyReview } from '../storylines/readingReview.js';
import { loadKnowledgeProjection } from '../views/projection.js';
import { trackEvidence } from '../views/storylinePerspectives.js';
import { knowledgeRequest } from './knowledge.js';

const query = z.object({ workspaceId: z.string().uuid(), scopeId: z.string().uuid().optional() }).strict();
const body = z
  .object({
    confirmed: z.literal(true),
    items: z
      .array(
        z.object({ key: z.string().min(1).max(1024), revision: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
      )
      .min(1)
      .max(30)
      .refine((items) => new Set(items.map((i) => i.key)).size === items.length),
  })
  .strict();

export function registerReadingReview(app: FastifyInstance) {
  app.post('/storylines/reading-review', (req, reply) =>
    knowledgeRequest(req, reply, async (ws) => {
      const actor = req.auth?.user?.id;
      if (!actor || req.auth?.via === 'api-key' || exchangeTarget())
        return reply.code(403).send({ message: '当前环境不可复核' });
      const scope = query.parse(req.query).scopeId ?? null;
      const { items } = body.parse(req.body);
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
          const { tracks, edges, families, history } = await trackEvidence(db, ws, scope, p, true);
          const available = new Map(rankReadings(tracks, edges, families, history).map((r) => [r.key, r]));
          const rows: Reading[] = [];
          for (const { key, revision } of items) {
            const r = available.get(key);
            if (
              !r ||
              r.before.text.length < 2 ||
              r.after.text.length < 2 ||
              readingRevision(ws, scope, r) !== revision
            )
              return;
            rows.push(r);
          }
          return { rows, meta: p.meta(p.nodes) };
        });
      const stale = { message: '阅读依据已变化，请刷新后重新核对' };
      const snapshot = await read();
      if (!snapshot) return reply.code(409).send(stale);
      const packet = reviewPacket(snapshot.rows);
      const stdin = JSON.stringify(packet);
      const ids = new Set(snapshot.rows.flatMap((r) => [r.before.meetingId, r.after.meetingId]));
      if (reply.raw.destroyed) return reply;
      const passed = await passAskEgress({
        ws,
        actor,
        destination: 'content_library/reading-review',
        ids,
        payload: stdin,
        reason: '确认通过问发送本次故事线前后事实节选与关系类型',
      });
      if (!passed) return reply.code(403).send({ message: '未通过外发检查' });
      if (reply.raw.destroyed) return reply;
      const result = await askOnce(reply, { system: readingPrompt, stdin });
      if (result.status !== 'done') {
        const failure = askFailure(result);
        return reply.code(failure.code).send(failure.body);
      }
      const verified = verifyReview(packet, result.text);
      if (!verified) return reply.code(422).send({ message: '复核缺少可验证的前后依据' });
      const current = await read();
      if (!current) return reply.code(409).send(stale);
      return { data: { items: verified }, meta: current.meta };
    }),
  );
}
