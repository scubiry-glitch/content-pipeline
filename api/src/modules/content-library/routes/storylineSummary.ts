import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { readContentModelJobOutput, runContentModelJob } from '../model/jobs.js';
import type { LLMAdapter } from '../types.js';
import { loadKnowledgeProjection } from '../views/projection.js';
import { parseSynthesis, prepareStorylineSummary, summaryView } from '../views/storylineSummary.js';
import { knowledgeRequest } from './knowledge.js';

const query = z
  .object({
    workspaceId: z.string().uuid().optional(),
    scopeId: z.string().uuid().optional(),
    source: z.enum(['document', 'discussion', 'meeting_question', 'meeting_signal']).optional(),
  })
  .strict();
const path = '/storylines/:id/summary';

export function registerStorylineSummary(app: FastifyInstance, provider?: LLMAdapter) {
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
      const prepared = await prepareStorylineSummary(db, ws, scope, q.source, p, line);
      const cached =
        !generating && prepared.refs.length
          ? await readContentModelJobOutput(db, prepared.input, provider)
          : undefined;
      return { prepared, cached };
    });
  }
  app.get(path, (req, reply) =>
    knowledgeRequest(req, reply, async (ws) => {
      const snapshot = await read(ws, req);
      if (!snapshot) return;
      return summaryView(
        snapshot.prepared,
        snapshot.cached === undefined ? 'evidence' : 'cached',
        snapshot.cached,
      );
    }),
  );
  app.post(path, (req, reply) =>
    knowledgeRequest(req, reply, async (ws) => {
      const first = await read(ws, req);
      if (!first) return;
      if (!first.prepared.refs.length) return summaryView(first.prepared, 'empty');
      const result = await runContentModelJob(first.prepared.input, {
        provider,
        validate: (raw) => {
          parseSynthesis(raw, first.prepared);
        },
      });
      // Membership, confidentiality or a human goal may have changed during the model call.
      const current = await read(ws, req);
      if (!current) return;
      if (current.prepared.input.revision !== first.prepared.input.revision)
        return summaryView(current.prepared, 'changed');
      return summaryView(current.prepared, result.status, 'output' in result ? result.output : undefined);
    }),
  );
}
