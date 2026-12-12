// api/src/modules/meeting-notes/routes/transcript.ts
// P6.17「核 · 原文」：会议逐字原文（只读，零 LLM）。
// 编号用 Stage 0 turn（与议题卡 #T 锚点、topicBriefService 的 sourceTurnPreviews 同一套）。

import type { FastifyInstance } from 'fastify';
import { authenticate } from '../../../middleware/auth.js';
import { requireWorkspaceId } from '../../../kernel/workspace/index.js';
import { buildStage0 } from '../runs/staged/stage0.js';
import type { MeetingNotesRouteCtx } from './context.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerTranscriptRoutes(fastify: FastifyInstance, { engine }: MeetingNotesRouteCtx): void {
  fastify.get<{ Params: { id: string } }>(
    '/meetings/:id/transcript',
    { preHandler: authenticate },
    async (request, reply) => {
      const { id } = request.params;
      if (!UUID_RE.test(id)) return reply.code(400).send({ error: 'Bad Request', message: 'invalid meeting id' });
      // 原文只给本工作区成员；API key 没有工作区，不返回
      const wsId = requireWorkspaceId(request, reply);
      if (!wsId) return reply;
      const res = await engine.deps.db.query(
        `SELECT a.content
           FROM v_mn_meeting m
           JOIN assets a ON a.id = m.id AND a.workspace_id = m.workspace_id
          WHERE m.id::text = $1 AND a.workspace_id = $2::uuid
          LIMIT 1`,
        [id, wsId],
      );
      const row = res.rows?.[0] as { content?: string | null } | undefined;
      if (!row) return reply.code(404).send({ error: 'Not Found', code: 'MEETING_NOT_FOUND' });
      if (!row.content) return { turns: [] };
      const stage0 = buildStage0({ content: row.content });
      const labels = new Map(stage0.speakers.map((s) => [s.key, s.label]));
      return {
        turns: stage0.turns.map((t) => ({
          turn: t.n,
          speaker: t.speaker ? labels.get(t.speaker) ?? t.speaker : null,
          text: t.text,
        })),
      };
    },
  );
}
