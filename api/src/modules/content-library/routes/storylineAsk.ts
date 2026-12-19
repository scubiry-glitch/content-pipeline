import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { exchangeTarget } from '../../../config/meetingExchange.js';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { angleId } from '../storylines/anglePreferences.js';
import { resolveLine } from '../storylines/identity.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import {
  buildStorylineAskPacket,
  STORYLINE_ASK_MAX_HISTORY,
  STORYLINE_ASK_MAX_STDIN,
  storylineAskPrompt,
} from '../storylines/storylineAsk.js';
import { loadKnowledgeProjection } from '../views/projection.js';
import { storylineGoal } from '../views/storylineDetail.js';
import { inKnowledgeWorkspace, knowledgeRequest } from './knowledge.js';
import { passAskEgress, streamAsk } from './knowledgeAsk.js';

const query = z
  .object({
    workspaceId: z.string().uuid().optional(),
    scopeId: z.string().uuid().optional(),
    source: z.enum(['document', 'meeting_question', 'discussion', 'meeting_signal']).optional(),
  })
  .strict();

const askBody = z
  .object({
    confirmed: z.literal(true),
    revision: angleId,
    question: z.string().trim().min(1).max(4000),
    history: z
      .array(
        z
          .object({
            role: z.enum(['user', 'assistant']),
            content: z.string().trim().min(1).max(4000),
          })
          .strict(),
      )
      .max(STORYLINE_ASK_MAX_HISTORY)
      .default([]),
  })
  .strict();

const stale = { message: '故事线材料已变化，请刷新后重新核对' };

function actorOf(req: FastifyRequest): string | undefined {
  const actor = req.auth?.user?.id;
  if (!actor || req.auth?.via === 'api-key') return undefined;
  return actor;
}

const idOf = (req: FastifyRequest) => z.object({ id: z.string().min(1).max(1024) }).parse(req.params).id;

async function snapshot(
  db: StorylineQueryClient,
  ws: string,
  ref: string,
  scope: string | null,
  source: z.output<typeof query>['source'],
  actor: string,
) {
  await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  if (
    scope &&
    !(await db.query('SELECT 1 FROM mn_scopes WHERE workspace_id=$1 AND id=$2', [ws, scope])).rows.length
  )
    return undefined;
  const p = await loadKnowledgeProjection(db, ws, scope, source);
  const { line } = resolveLine(ws, p.lines, ref, p.aliases);
  if (!line) return undefined;
  const { goal } = await storylineGoal(db, ws, scope, p, line);
  const ledger =
    p.growth && line.members.length
      ? await (await import('../../meeting-notes/index.js')).readStorylineLedger(db, ws, scope)
      : [];
  const packet = buildStorylineAskPacket({ ws, scope, source, actor, p, line, goal: goal.text, ledger });
  return { packet, meta: p.meta(line.members) };
}

export function registerStorylineAsk(app: FastifyInstance) {
  app.get('/storylines/:id/ask-context', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      const actor = actorOf(req);
      if (!actor) return reply.code(403).send({ message: '需要个人身份' });
      const q = query.parse(req.query);
      const snap = await snapshot(db, ws, idOf(req), q.scopeId ?? null, q.source, actor);
      if (!snap) return undefined;
      const { packet, meta } = snap;
      return {
        data: {
          enabled: !exchangeTarget() && packet.items.length > 0,
          revision: packet.revision,
          title: packet.title,
          goal: packet.goal,
          totalMembers: packet.totalMembers,
          truncated: packet.truncated,
          facts: packet.items,
          prompts: packet.prompts,
        },
        meta,
      };
    }),
  );

  app.post('/storylines/:id/ask', (req, reply) =>
    knowledgeRequest(req, reply, async (ws) => {
      const actor = actorOf(req);
      if (!actor) return reply.code(403).send({ message: '需要个人身份' });
      if (exchangeTarget()) return reply.code(403).send({ message: '当前环境不可提问' });
      const q = query.parse(req.query);
      const ref = idOf(req);
      const body = askBody.parse(req.body);
      const first = await withWorkspaceTx(ws, (db) =>
        snapshot(db, ws, ref, q.scopeId ?? null, q.source, actor),
      );
      if (!first || !first.packet.items.length || first.packet.revision !== body.revision)
        return reply.code(409).send(stale);
      const input = storylineAskPrompt(first.packet, body.history, body.question);
      if (input.stdin.length > STORYLINE_ASK_MAX_STDIN)
        return reply.code(413).send({ message: '材料或对话过长，请清空后重试' });
      if (reply.raw.destroyed) return reply;
      const passed = await passAskEgress({
        ws,
        actor,
        destination: 'content_library/storyline-ask',
        ids: first.packet.egressIds,
        payload: input.stdin,
        reason: '确认通过问发送故事线已预览的证据节选',
      });
      if (!passed) return reply.code(403).send({ message: '未通过外发检查' });
      return streamAsk(reply, {
        ...input,
        meta: first.meta,
        failed: '提问未完成，请重试',
        interrupted: '提问中断，请稍后重试',
      });
    }),
  );
}
