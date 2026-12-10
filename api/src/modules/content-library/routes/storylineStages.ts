import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { readContentModelJobOutput, runContentModelJob } from '../model/jobs.js';
import type { LLMAdapter } from '../types.js';
import { loadKnowledgeProjection } from '../views/projection.js';
import { parseStageNarratives, prepareStorylineStages, stagesView } from '../views/storylineStages.js';
import { knowledgeRequest } from './knowledge.js';

// 线内时间推进的阶段命名（确定性叙事 + 可选模型命名）：
// GET 读缓存（0 次模型调用）；POST 触发生成（走 summary 任务的配额与缓存，见 storylineStages.ts）。
const query = z
  .object({
    workspaceId: z.string().uuid().optional(),
    scopeId: z.string().uuid().optional(),
    source: z.enum(['document', 'discussion', 'meeting_question', 'meeting_signal']).optional(),
  })
  .strict();
const path = '/storylines/:id/stages';

export function registerStorylineStages(app: FastifyInstance, provider?: LLMAdapter) {
  function read(ws: string, req: FastifyRequest) {
    const generating = req.method === 'POST';
    const q = (generating ? query.required({ workspaceId: true }) : query).parse(req.query);
    const { id } = z.object({ id: z.string().min(1).max(200) }).parse(req.params);
    return withWorkspaceTx(ws, async (db) => {
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const scope = q.scopeId?.toLowerCase() ?? null;
      if (
        scope &&
        !(await db.query('SELECT 1 FROM mn_scopes WHERE id=$1 AND workspace_id=$2', [scope, ws])).rows.length
      )
        return;
      const p = await loadKnowledgeProjection(db, ws, scope, q.source);
      const line = p.lines.find((l) => l.key === id);
      if (!line) return;
      const prepared = await prepareStorylineStages(db, ws, scope, q.source, p, line);
      const cached =
        !generating && prepared.steps.length
          ? await readContentModelJobOutput(db, prepared.input, provider)
          : undefined;
      return { prepared, cached };
    });
  }
  app.get(path, (req, reply) =>
    knowledgeRequest(req, reply, async (ws) => {
      const snapshot = await read(ws, req);
      if (!snapshot) return;
      return stagesView(
        snapshot.prepared,
        snapshot.prepared.steps.length === 0 ? 'empty' : snapshot.cached === undefined ? 'evidence' : 'cached',
        snapshot.cached,
      );
    }),
  );
  app.post(path, (req, reply) =>
    knowledgeRequest(req, reply, async (ws) => {
      const first = await read(ws, req);
      if (!first) return;
      if (!first.prepared.steps.length) return stagesView(first.prepared, 'empty');
      const result = await runContentModelJob(first.prepared.input, {
        provider,
        validate: (raw) => {
          parseStageNarratives(raw, first.prepared.steps.length);
        },
      });
      // Membership, confidentiality or titles may have changed during the model call.
      const current = await read(ws, req);
      if (!current) return;
      if (current.prepared.input.revision !== first.prepared.input.revision)
        return stagesView(current.prepared, 'changed');
      return stagesView(current.prepared, result.status, 'output' in result ? result.output : undefined);
    }),
  );
}
