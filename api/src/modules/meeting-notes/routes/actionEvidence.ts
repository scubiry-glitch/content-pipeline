import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../../../middleware/auth.js';
import { buildViewMeta } from '../../../kernel/contracts/index.js';
import { evaluateEgressGate } from '../../../kernel/egress/index.js';
import { currentWorkspaceId, NO_WORKSPACE_SENTINEL } from '../../../kernel/workspace/index.js';
import { assembleEvidence, evidencePrompt, reviewEvidence } from '../review/actionEvidence.js';
import { visibleAsset } from '../scope/visibility.js';
import { buildStage0 } from '../runs/staged/stage0.js';
import { stagedLlmProviderFromEnv } from '../runs/staged/stagedLlm.js';
import type { DatabaseAdapter, LLMAdapter } from '../types.js';

type Deps = { db: DatabaseAdapter; llm: Pick<LLMAdapter, 'completeWithSystem'> };
type Key = { workspace: string; actor: string; id: string; scopeId?: string };
class Stop extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
const params = z.object({ id: z.string().uuid() });
const query = z.object({ scopeId: z.string().uuid().optional() }).strict();
const approval = z
  .object({ sourceVersion: z.string().regex(/^[a-f0-9]{64}$/), confirmed: z.literal(true) })
  .strict();

async function read(db: DatabaseAdapter, key: Key) {
  const { rows } = await db.query(
    `SELECT a.id AS mid,a.content,c.anchor_turns AS anchors,c.evidence_refs AS refs,
 c.source,c.updated_at,c.text,c.person_id,c.state
 FROM mn_commitments c
 JOIN v_mn_meeting m ON m.workspace_id=$1 AND m.id=c.meeting_id::text
 JOIN assets a ON a.workspace_id=$1 AND a.id=m.id AND ${visibleAsset('a')}
 WHERE c.workspace_id=$1 AND c.id=$2 AND c.node_status='active' AND c.retracted_at IS NULL
 AND c.confidentiality IN ('public','internal')
 AND ($3::uuid IS NULL OR EXISTS(SELECT FROM mn_scope_members b JOIN mn_scopes s
 ON s.id=b.scope_id AND s.workspace_id=$1 AND s.status='active'
 WHERE b.workspace_id=$1 AND b.scope_id=$3 AND b.meeting_id=c.meeting_id))`,
    [key.workspace, key.id, key.scopeId ?? null],
  );
  if (!rows.length) throw new Stop(404, 'NOT_FOUND');
  const row = rows[0];
  const provider = stagedLlmProviderFromEnv() ?? undefined;
  const version = createHash('sha256')
    .update(JSON.stringify([key, row, provider, evidencePrompt]))
    .digest('hex');
  return { row, version, provider };
}

export function registerActionEvidence(app: FastifyInstance, deps: Deps) {
  app.route({
    method: ['GET', 'POST'],
    url: '/commitments/:id/evidence',
    preHandler: authenticate,
    async handler(req, reply) {
      reply.header('Cache-Control', 'no-store');
      const workspace = currentWorkspaceId(req),
        actor = req.auth?.user?.id;
      if (!workspace || workspace === NO_WORKSPACE_SENTINEL || !actor || actor === 'api-key')
        return reply.code(403).send({ code: 'SESSION_REQUIRED' });
      const p = params.safeParse(req.params),
        q = query.safeParse(req.query);
      if (!p.success || !q.success) return reply.code(400).send({ code: 'INVALID_EVIDENCE' });
      const key = { workspace, actor, id: p.data.id, scopeId: q.data.scopeId };
      const post = req.method === 'POST';
      const confirm = approval.safeParse(req.body);
      if (post && !confirm.success) return reply.code(400).send({ code: 'CONFIRMATION_REQUIRED' });
      const run = <T>(fn: (db: DatabaseAdapter) => Promise<T>) =>
        deps.db.withWorkspace ? deps.db.withWorkspace(workspace, fn) : fn(deps.db);
      try {
        const { row, version, provider } = await run((db) => read(db, key));
        const assertCurrent = async (db: DatabaseAdapter) => {
          if ((await read(db, key)).version !== version) throw new Stop(409, 'PREVIEW_CHANGED');
        };
        const evidence = assembleEvidence(
          buildStage0({ content: row.content ?? '' }).turns,
          row.anchors,
          row.refs,
        );
        // Bind consent to the exact excerpts as well as the source and reviewer.
        const sourceVersion = createHash('sha256').update(JSON.stringify([version, evidence])).digest('hex');
        if (post && (!confirm.success || confirm.data.sourceVersion !== sourceVersion))
          throw new Stop(409, 'PREVIEW_CHANGED');
        const meta = buildViewMeta([{ source: row.source, updated_at: row.updated_at }], {
          forceDegraded: !!evidence.issue,
        });
        if (!post) return { data: { meetingId: row.mid, sourceVersion, ...evidence }, meta };
        if (evidence.issue) throw new Stop(422, 'MANUAL_REVIEW_REQUIRED');
        const data = await reviewEvidence(evidence, async (packet) => {
          const payload = JSON.stringify(packet);
          // Commit the audit before inference; do not hold a database transaction open while waiting.
          await run(async (db) => {
            await assertCurrent(db);
            const gate = await evaluateEgressGate(db, {
              workspaceId: workspace,
              channel: 'document_enrichment',
              destination: 'meeting-notes/action-evidence/' + (provider ?? 'default'),
              items: [key.id, row.mid].map((id) => ({ id, confidentiality: 'secret' })),
              payloadSummary: payload,
              actorId: actor,
              humanConfirmed: true,
              confirmedBy: actor,
              confirmationReason: '用户预览原会节选并确认本次承诺复核',
            });
            if (!gate.allowed || !gate.auditId) throw new Stop(403, 'EGRESS_DENIED');
          });
          const raw = await deps.llm.completeWithSystem(evidencePrompt, payload, {
            temperature: 0,
            maxTokens: 500,
            responseFormat: 'json',
            provider,
          });
          try {
            return JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')) as unknown;
          } catch {
            return null;
          }
        });
        await run(assertCurrent);
        return { data, meta: data.reason ? { ...meta, display_state: 'degraded' } : meta };
      } catch (e) {
        if (e instanceof Stop) return reply.code(e.status).send({ code: e.code });
        return reply.code(502).send({ code: 'EVIDENCE_UNAVAILABLE' });
      }
    },
  });
}
