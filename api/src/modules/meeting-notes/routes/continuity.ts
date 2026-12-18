import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { currentWorkspaceId, withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { reviewOptions } from './scopeReview.js';
import { activeScope, ledgerHistory, scopeCommitments, responsibility } from '../l3/continuity.js';
import { handoverTimeline, saveHandover, handoverInput } from '../l3/handover.js';
import { reviewWritesEnabled } from '../../../config/scopeReview.js';
import { ReviewError, uuid } from '../scope/decision.js';
import { links } from '../scope/followUp.js';
import type { MeetingNotesRouteCtx } from './context.js';

const kindMap = { commitments: 'commitment', decisions: 'decision', assumptions: 'assumption' } as const;
const meta = (empty: boolean) => ({
  source: 'staged',
  freshness: new Date().toISOString(),
  display_state: empty ? 'empty' : 'ok',
});
const historyQuery = z
  .object({
    scopeId: uuid.optional(),
    asOf: z.string().datetime({ offset: true }).optional(),
    knownAt: z.string().datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    offset: z.coerce.number().int().min(0).max(1000000).default(0),
  })
  .strict();
export function registerLedgerHistory(app: FastifyInstance, tx: typeof withWorkspaceTx = withWorkspaceTx) {
  app.get('/ledger/:kind/:id/history', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const ws = currentWorkspaceId(req);
    if (!ws || !req.auth?.workspace?.id || !req.auth.user?.id)
      return reply.code(403).send({ code: 'WORKSPACE_REQUIRED' });
    const params = z
      .object({ kind: z.enum(['commitments', 'decisions', 'assumptions']), id: uuid })
      .safeParse(req.params);
    const query = historyQuery.safeParse(req.query);
    if (!params.success || !query.success) return reply.code(400).send({ code: 'INVALID_HISTORY' });
    const kind = kindMap[params.data.kind],
      id = params.data.id;
    const result = await tx<
      | {
          references: Awaited<ReturnType<typeof links>>;
          snapshot: 'current';
          item: unknown;
          events: unknown[];
          more: boolean;
          transfers: unknown[];
          writable: boolean;
        }
      | undefined
    >(ws, async (db) => {
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const data = await ledgerHistory(db, ws, kind, id, query.data);
      if (!data) return;
      const references = await links(db, ws, query.data.scopeId ?? null, [{ kind, id }]);
      const transfers =
        kind === 'commitment'
          ? await handoverTimeline(db, ws, id, query.data.scopeId ?? null, query.data)
          : [];
      return { ...data, references, transfers, writable: reviewWritesEnabled() && !!req.auth?.user?.id };
    });
    if (!result) return reply.code(404).send({ code: 'NOT_FOUND' });
    return {
      data: result,
      meta: {
        ...meta(false),
        ...(result.references === null ? { display_state: 'degraded', missing: ['references'] } : {}),
      },
    };
  });
}

export function registerCommitmentAxes(app: FastifyInstance, { engine }: MeetingNotesRouteCtx) {
  const tx = engine.deps.db.withWorkspace ?? withWorkspaceTx;
  app.post('/commitments/:id/handover', reviewOptions, async (req, reply) => {
    const ws = req.auth?.workspace?.id,
      actor = req.auth?.user?.id;
    if (!ws || !actor || !reviewWritesEnabled()) return reply.code(403).send({ code: 'FORBIDDEN' });
    try {
      const data = await tx(ws, (db) =>
        saveHandover(
          db,
          ws,
          actor,
          uuid.parse((req.params as { id: string }).id),
          uuid.parse(req.headers['idempotency-key']),
          handoverInput.parse(req.body),
        ),
      );
      return { data, meta: meta(false) };
    } catch (e) {
      if (e instanceof ReviewError) return reply.code(e.status).send({ code: e.code });
      if (e instanceof z.ZodError) return reply.code(400).send({ code: 'INVALID_HANDOVER' });
      throw e;
    }
  });
  for (const view of ['commitments', 'responsibility']) {
    app.get('/scopes/:id/' + view, reviewOptions, async (req, reply) => {
      const ws = req.auth?.workspace?.id;
      if (!ws) return reply.code(403).send({ code: 'WORKSPACE_REQUIRED' });
      const q = z
        .object({ personId: uuid.optional(), state: z.string().max(40).optional() })
        .safeParse(req.query);
      if (!q.success) return reply.code(400).send({ code: 'INVALID_QUERY' });
      const key = (req.params as { id: string }).id;
      const result = await tx(ws, async (db) => {
        await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const scope = await activeScope(db, ws, key);
        if (!scope) return;
        const rows = await scopeCommitments(db, ws, scope, q.data);
        if (view === 'commitments') return { items: rows, meta: meta(!rows.length) };
        const totals = responsibility(rows);
        const attention = new Map<string, number>();
        await db.query('SAVEPOINT attention');
        let partial = false;
        try {
          const hours = await db.query(
            `SELECT user_id,sum(hours) AS n FROM ceo_attention_alloc
         WHERE workspace_id=$1 AND scope_id=$2 AND week_start>=CURRENT_DATE-28 GROUP BY user_id`,
            [ws, scope],
          );
          for (const r of hours.rows) attention.set(r.user_id, Number(r.n));
        } catch {
          await db.query('ROLLBACK TO SAVEPOINT attention');
          partial = true;
        }
        await db.query('RELEASE SAVEPOINT attention');
        return {
          ...totals,
          items: totals.items.map((p) => ({
            ...p,
            fulfillRate: Number((p.done / p.total).toFixed(3)),
            attentionHours4w: attention.get(p.personId) ?? null,
          })),
          computedAt: new Date().toISOString(),
          meta: {
            ...meta(!rows.length),
            ...(partial ? { display_state: 'degraded', missing: ['attention'] } : {}),
          },
        };
      });
      return result ?? reply.code(404).send({ code: 'NOT_FOUND' });
    });
  }
}
