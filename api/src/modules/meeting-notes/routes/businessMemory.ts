import { competingTasks, compareReading } from '../memory/compare.js';
import { trialPrompt } from '../memory/understanding.js';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../../../middleware/auth.js';
import { buildViewMeta } from '../../../kernel/contracts/index.js';
import { evaluateEgressGate } from '../../../kernel/egress/index.js';
import { currentWorkspaceId, NO_WORKSPACE_SENTINEL } from '../../../kernel/workspace/index.js';
import { reviewWritesEnabled } from '../../../config/scopeReview.js';
import { exchangeTarget } from '../../../config/meetingExchange.js';
import { stagedLlmProviderFromEnv } from '../runs/staged/stagedLlm.js';
import { reportedItems } from '../l3/continuity.js';
import { emitRelationChanged } from '../l3/propagation.js';
import { meetingMemory } from '../memory/read.js';
import { assessChange, memoryPrompt } from '../memory/change.js';
import type { DatabaseAdapter, LLMAdapter, EventBusAdapter } from '../types.js';

type Deps = { db: DatabaseAdapter; llm: Pick<LLMAdapter, 'completeWithSystem'>; eventBus?: EventBusAdapter };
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
  .object({
    confirmed: z.literal(true),
    commitmentId: z.string().uuid(),
    sourceVersion: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const compare = approval.omit({ commitmentId: true }).extend({ compare: z.literal(true) });
const progress = approval.extend({
  turn: z.number().int().positive(),
  quote: z.string().trim().min(4).max(150),
});

// Manual confirmation is independent of inference. Never update or revive an existing relation.
async function record(
  db: DatabaseAdapter,
  workspace: string,
  actor: string,
  meeting: string,
  input: z.infer<typeof progress>,
) {
  const { commitmentId, turn, quote } = input;
  const result = await db.query(
    `INSERT INTO mn_relations
 (workspace_id,src_type,src_id,dst_type,dst_id,rel,layer,meeting_id,meeting_date,evidence,attrs,created_by,status)
 SELECT $1,'mn.meeting',$2::uuid,'mn.commitment',$3,'progresses','L2',$2::uuid,m.meeting_date,$4::jsonb,$5::jsonb,'human','active'
 FROM v_mn_meeting m WHERE m.workspace_id=$1 AND m.id=($2::uuid)::text AND NOT EXISTS (
 SELECT FROM mn_relations r WHERE r.workspace_id=$1 AND r.dst_type='mn.commitment' AND r.dst_id=$3
 AND ((r.src_type='mn.meeting' AND r.src_id=$2::uuid AND r.rel IN ('progresses','completes','cancels'))
 OR (r.rel IN ('completes','cancels') AND r.status='active')))
 ON CONFLICT DO NOTHING RETURNING id`,
    [
      workspace,
      meeting,
      commitmentId,
      JSON.stringify([{ turn, quote }]),
      JSON.stringify({ review: { by: actor, action: 'confirm', at: new Date().toISOString() } }),
    ],
  );
  if (!result.rows.length) throw new Stop(409, 'PREVIEW_CHANGED');
  return result.rows[0].id as string;
}

export function registerBusinessMemory(app: FastifyInstance, deps: Deps) {
  for (const write of [false, true])
    app.route({
      method: write ? 'POST' : ['GET', 'POST'],
      url: '/meetings/:id/business-memory' + (write ? '/progress' : ''),
      preHandler: authenticate,
      async handler(req, reply) {
        reply.header('Cache-Control', 'no-store');
        const workspace = currentWorkspaceId(req),
          actor = req.auth?.user?.id;
        if (
          !workspace ||
          workspace === NO_WORKSPACE_SENTINEL ||
          !actor ||
          actor === 'api-key' ||
          req.auth?.via !== 'session'
        )
          return reply.code(403).send({ code: 'SESSION_REQUIRED' });
        const p = params.safeParse(req.params),
          q = query.safeParse(req.query);
        if (!p.success || !q.success) return reply.code(400).send({ code: 'INVALID_INPUT' });
        const id = p.data.id,
          scope = q.data.scopeId ?? null;
        const input = (write ? progress : z.union([approval, compare])).safeParse(req.body);
        if (req.method === 'POST' && !input.success)
          return reply.code(400).send({ code: 'CONFIRMATION_REQUIRED' });
        const provider = stagedLlmProviderFromEnv() ?? undefined;
        const canRecord = !!deps.db.withWorkspace && reviewWritesEnabled();
        const canReview = exchangeTarget() !== 'volcano-beijing';
        const run = <T>(fn: (tx: DatabaseAdapter) => Promise<T>) =>
          deps.db.withWorkspace ? deps.db.withWorkspace(workspace, fn) : fn(deps.db);
        const preview = async (db: DatabaseAdapter) => {
          const view = await meetingMemory(db, workspace, id, scope);
          if (!view) throw new Stop(404, 'NOT_FOUND');
          const comparison = competingTasks(view.items);
          const sourceVersion = createHash('sha256')
            .update(
              JSON.stringify([
                workspace,
                actor,
                scope,
                view,
                provider,
                memoryPrompt,
                comparison,
                trialPrompt,
              ]),
            )
            .digest('hex');
          const meta = buildViewMeta(view.items, { forceDegraded: view.more });
          return { data: { ...view, sourceVersion, canRecord, canReview, comparison }, meta };
        };
        async function checked(db: DatabaseAdapter) {
          const { data, meta } = await preview(db);
          if (!input.success || input.data.sourceVersion !== data.sourceVersion)
            throw new Stop(409, 'PREVIEW_CHANGED');
          return { data, meta };
        }
        async function selected(db: DatabaseAdapter) {
          const { data, meta } = await checked(db);
          if (!input.success || !('commitmentId' in input.data)) throw new Stop(400, 'INVALID_INPUT');
          const key = input.data.commitmentId;
          const item = data.items.find((x) => x.id === key);
          if (!item) throw new Stop(404, 'NOT_FOUND');
          return { item, meta };
        }
        try {
          if (req.method === 'GET') return await run(preview);
          if (write) {
            if (!canRecord) throw new Stop(403, 'REVIEW_DISABLED');
            const body = progress.parse(req.body);
            const result = await run(async (db) => {
              const member = await db.query(
                'SELECT FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 FOR SHARE',
                [workspace, actor],
              );
              if (!member.rows.length) throw new Stop(403, 'FORBIDDEN');
              await db.query('SELECT id FROM mn_commitments WHERE workspace_id=$1 AND id=$2 FOR UPDATE', [
                workspace,
                body.commitmentId,
              ]);
              const { item, meta } = await selected(db);
              if (
                item.closed ||
                item.ambiguous ||
                item.baseline.length ||
                !item.current.some((l) => l.turn === body.turn && l.text.includes(body.quote))
              )
                throw new Stop(409, 'PREVIEW_CHANGED');
              const relationId = await record(db, workspace, actor, id, body);
              // Commit only if the shared follow-up view can actually consume this report.
              const reports = await reportedItems(db, workspace, id, scope);
              if (
                !reports.some(
                  (r) =>
                    r.id === item.id &&
                    r.rel === 'progresses' &&
                    r.status === 'active' &&
                    r.turn === body.turn,
                )
              )
                throw new Stop(409, 'PREVIEW_CHANGED');
              return { data: { relationId }, meta };
            });
            await emitRelationChanged(deps, {
              workspaceId: workspace,
              relationIds: [result.data.relationId],
              cause: 'review.confirm',
            });
            return result;
          }
          if (!canReview) throw new Stop(403, 'REVIEW_DISABLED');
          const ask = async (system: string, packet: unknown, ids: string[]) => {
            const payload = JSON.stringify(packet);
            await run(async (db) => {
              await checked(db);
              const gate = await evaluateEgressGate(db, {
                workspaceId: workspace,
                channel: 'document_enrichment',
                destination: 'meeting-notes/business-memory/' + (provider ?? 'default'),
                items: ids.map((id) => ({ id, confidentiality: 'secret' })),
                payloadSummary: payload,
                actorId: actor,
                humanConfirmed: true,
                confirmedBy: actor,
                confirmationReason: '用户预览跨会节选后确认本项对照',
              });
              if (!gate.allowed || !gate.auditId) throw new Stop(403, 'EGRESS_DENIED');
            });
            const raw = await deps.llm.completeWithSystem(system, payload, {
              temperature: 0,
              maxTokens: 500,
              responseFormat: 'json',
              provider,
            });
            try {
              return JSON.parse(
                raw.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, ''),
              ) as unknown;
            } catch {
              return null;
            }
          };
          if (input.success && 'compare' in input.data) {
            const { data: view, meta } = await run(checked);
            const group = view.comparison;
            if (!group) throw new Stop(409, 'PREVIEW_CHANGED');
            const items = view.items.filter((x) => group.ids.includes(x.id));
            const ids = [
              id,
              ...items.flatMap((x) => [
                x.id,
                x.sourceId,
                ...x.history.map((h) => h.meetingId),
                ...(x.context ?? []).map((c) => c.meetingId),
              ]),
            ];
            const data = compareReading(group, await ask(trialPrompt, group.packet, ids));
            await run(checked);
            return {
              data,
              meta: data.change === 'uncertain' ? { ...meta, display_state: 'degraded' } : meta,
            };
          }
          const { item, meta } = await run(selected);
          const data = await assessChange(item, (system, packet) =>
            ask(system, packet, [
              id,
              item.id,
              item.sourceId,
              ...(packet.history ? item.history.map((h) => h.meetingId) : []),
              ...(packet.background ? (item.context ?? []).map((c) => c.meetingId) : []),
            ]),
          );
          await run(selected);
          return { data, meta: data.change === 'uncertain' ? { ...meta, display_state: 'degraded' } : meta };
        } catch (e) {
          if (e instanceof Stop) return reply.code(e.status).send({ code: e.code });
          return reply.code(502).send({ code: 'MEMORY_UNAVAILABLE' });
        }
      },
    });
}
