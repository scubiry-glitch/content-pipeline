import { groupNews } from './newsEvents.js';
import { newsStats, nonNews } from './newsIntake.js';
import { citationSummary } from './citationSummary.js';
import { recordFeedback } from './feedback.js';
import { scheduleStatus } from './schedule.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import { authenticate } from '../../middleware/auth.js';
import { withWorkspaceTx } from '../../kernel/workspace/withWorkspace.js';
import { query } from '../../db/connection.js';
import { archiveTopics } from './composition.js';
import { configSchema, date, fail, hash, initialProducts, product } from './contracts.js';
import {
  createIssue,
  decide,
  getRun,
  intake,
  putProduct,
  saveEvidence,
  selectTopic,
  type Tx,
} from './store.js';
import { deliver, reconcile } from './delivery.js';
import { retry, startResearchWorker } from './worker.js';

function session(req: FastifyRequest, admin = false) {
  const auth = req.auth;
  if (!auth?.workspace || auth.via !== 'session') fail(403, '请选择有权限的工作区');
  if (admin && auth.workspace.role === 'member') fail(403, '需要本工作区管理员');
  return {
    ws: auth.workspace.id,
    slug: auth.workspace.slug,
    actor: { id: auth.user.id, role: auth.workspace.role },
  };
}
const idParams = z.object({ id: z.string().uuid() });
const pid = (req: FastifyRequest) => idParams.parse(req.params).id;
export interface ResearchRoutesOptions {
  tx?: Tx;
  authorize?: typeof authenticate;
  startWorker?: boolean;
}
export async function researchRoutes(app: FastifyInstance, opts: ResearchRoutesOptions) {
  const tx = opts.tx ?? withWorkspaceTx;
  // 正式投递在 NOBYPASSRLS 角色下执行，保证 FORCE RLS 真实生效（deliver() 用此校验隔离）。
  const deliveryTx: Tx = (ws, fn) =>
    withWorkspaceTx(ws, async (client) => {
      await client.query('SET LOCAL ROLE research_app');
      return fn(client);
    });
  app.addHook('preHandler', opts.authorize ?? authenticate);
  app.addHook('preHandler', async (req) => {
    session(req);
  });
  app.setErrorHandler((e, req, reply) => {
    if (e instanceof ZodError) return reply.code(400).send({ message: '输入字段无效', issues: e.issues });
    if (e.code === '42P01') return reply.code(503).send({ message: '研究产品尚未安装数据库迁移' });
    const code = e.statusCode ?? 500;
    if (code >= 500) req.log.error(e);
    reply.code(code).send({ message: code >= 500 ? '研究服务暂时不可用' : e.message });
  });
  app.get('/products', async (req) => {
    const { ws, slug } = session(req);
    const rows = await tx(ws, (db) =>
      db.query(
        `SELECT p.product,p.config,p.revision,last_run.issue_date,last_run.state,last_run.attempts,last_run.topic_count,
                last_run.delivery=p.config->'delivery' AS destination_current,
                receipt.state AS delivery_state,coalesce(receipt.message_id ~ '[^[:space:]]',false) AS has_receipt,
                EXISTS (SELECT FROM jsonb_array_elements(last_run.decisions) c
                  WHERE c->>'stage'='delivery' AND c->>'cardMessageId' ~ '[^[:space:]]') AS has_card_receipt
           FROM research_products p
           LEFT JOIN LATERAL (
             SELECT r.id,r.issue_date::text AS issue_date,r.state,r.attempts,r.decisions,
                    jsonb_array_length(r.result->'topics') AS topic_count,
                    r.input->'config'->'delivery' AS delivery FROM research_runs r
             WHERE r.workspace_id=$1 AND r.product=p.product AND r.kind IN ('topics','daily')
             ORDER BY r.issue_date DESC,r.version DESC LIMIT 1
           ) last_run ON true
           LEFT JOIN LATERAL (
             SELECT d.state,d.message_id FROM research_deliveries d
             WHERE d.workspace_id=$1 AND d.run_id=last_run.id ORDER BY d.updated_at DESC LIMIT 1
           ) receipt ON true
           WHERE p.workspace_id=$1 ORDER BY p.product`,
        [ws],
      ),
    );
    return {
      workspace: ws,
      slug,
      products: rows.rows.map(row => ({ ...row, schedule: scheduleStatus(row.config, new Date()) })),
      templates:
        slug === 'default' ? initialProducts('98wiki') : slug === '99wiki' ? initialProducts('99wiki') : {},
    };
  });
  app.put('/products/:product', async (req) => {
    const { ws } = session(req, true);
    const key = z.object({ product }).parse(req.params).product;
    const { config, previous } = z
      .object({ config: configSchema, previous: z.number().int().min(0) })
      .parse(req.body);
    return tx(ws, (db) => putProduct(db, ws, key, config, previous));
  });
  app.post('/evidence', async (req) => {
    const payload = intake.parse(req.body);
    const { ws } = session(req, !!payload.publication);
    return { id: await tx(ws, (db) => saveEvidence(db, ws, payload)) };
  });
  app.post('/topic-archives', async (req) => {
    const { ws, slug } = session(req, true);
    const archive = archiveTopics(req.body, slug === 'default' ? '98wiki' : slug);
    const day = date.parse(archive.date),
      digest = hash(JSON.stringify(archive.raw));
    await tx(ws, (db) =>
      db.query(
        'INSERT INTO research_topic_archives(workspace_id,issue_date,digest,archive) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [ws, day, digest, archive],
      ),
    );
    return { day, digest, accepted: archive.selected.length, rejected: archive.rejected.length };
  });
  app.get('/runs', async (req) => {
    const { ws } = session(req);
    return (
      await tx(ws, (db) =>
        db.query(
          `SELECT id,product,kind,issue_date::text AS issue_date,version,state,step,updated_at,error
      FROM research_runs WHERE workspace_id=$1 ORDER BY updated_at DESC LIMIT 100`,
          [ws],
        ),
      )
    ).rows;
  });
  app.post('/runs', async (req) => {
    const { ws } = session(req);
    const p = z
      .object({ product, date, previousVersion: z.number().int().positive().optional() })
      .parse(req.body);
    return tx(ws, (db) => createIssue(db, ws, p.product, p.date, p.previousVersion));
  });
  app.get('/runs/:id', async (req) => {
    const { ws } = session(req),
      id = pid(req);
    return tx(ws, async (db) => {
      const r = await getRun(db, ws, id);
      const artifacts = await db.query(
        'SELECT name,mime,digest FROM research_artifacts WHERE workspace_id=$1 AND run_id=$2 ORDER BY name',
        [ws, id],
      );
      const receipts = await db.query(
        'SELECT id,account,destination,state,message_id,updated_at FROM research_deliveries WHERE workspace_id=$1 AND run_id=$2',
        [ws, id],
      );
      const attempts = await db.query(
        'SELECT step,state,started_at,finished_at,error FROM research_attempts WHERE workspace_id=$1 AND run_id=$2 ORDER BY started_at',
        [ws, id],
      );
      const { claim, lease_until, ...detail } = r as typeof r & { lease_until: unknown };
      const news = r.kind !== 'study' && r.input.evidence ? {
        ...newsStats(r.input.evidence, r.input.cutoff),
        events24:groupNews([...new Map(r.input.evidence.filter(e=>{
          const age = Date.parse(r.input.cutoff)-Date.parse(e.observedAt);
          return age>=0 && age<=86400000 && !nonNews(e.title) && e.channel!=='当日农历 节日';
        }).map(e=>[e.originalUrl || e.sourceUrl || e.id,e])).values()]).length,
      } : undefined;
      return { ...detail, news, citationSummary:citationSummary(r), artifacts: artifacts.rows, receipts: receipts.rows, attemptHistory: attempts.rows };
    });
  });
  app.post('/runs/:id/feedback', async req => {
    const { ws,actor } = session(req);
    const { key,action } = z.object({key:z.string().min(1).max(4000), action:z.enum(['watch','dismiss'])}).parse(req.body);
    return tx(ws, db=>recordFeedback(db,ws,pid(req),key,action,actor.id));
  });
  app.post('/runs/:id/select', async (req) => {
    const { ws,actor } = session(req);
    const { key,confirmed } = z.object({ key: z.string().min(1).max(4000), confirmed:z.boolean().default(false) }).parse(req.body);
    return tx(ws, async db => {
      const study = await selectTopic(db, ws, pid(req), key, {...actor,confirmed});
      await recordFeedback(db,ws,pid(req),key,'study',actor.id);
      return study;
    });
  });
  app.post('/runs/:id/decision', async (req) => {
    const { ws, actor } = session(req);
    const p = z
      .object({
        stage: z.enum(['card', 'final']),
        digest: z.string().length(64),
        accept: z.boolean(),
        note: z.string().max(4000),
      })
      .refine((p) => p.accept || p.note.trim().length > 0)
      .parse(req.body);
    return tx(ws, (db) => decide(db, ws, pid(req), actor, p.stage, p.digest, p.accept, p.note));
  });
  app.post('/runs/:id/retry', async (req) => {
    const { ws } = session(req);
    const opts = z.object({ refreshEvidence: z.boolean().default(false) }).parse(req.body ?? {});
    await tx(ws, (db) => retry(db, ws, pid(req), opts.refreshEvidence));
    return { queued: true };
  });
  app.get('/runs/:id/files/:name', async (req, reply) => {
    const { ws } = session(req);
    const { id, name } = idParams.extend({ name: z.string().regex(/^[a-zA-Z0-9.-]+$/) }).parse(req.params);
    const file = await tx(ws, async (db) => {
      const r = await db.query(
        'SELECT mime,content FROM research_artifacts WHERE workspace_id=$1 AND run_id=$2 AND name=$3',
        [ws, id, name],
      );
      return r.rows[0] ?? fail(404, '产物不存在');
    });
    return reply
      .type(file.mime)
      .header('Content-Disposition', 'attachment; filename="' + name + '"')
      .header('Cache-Control', 'private, no-store')
      .send(file.content);
  });
  app.post('/runs/:id/send', async (req) => {
    const { ws, actor } = session(req);
    const p = z.object({ confirmed: z.boolean() }).parse(req.body);
    return deliver(deliveryTx, ws, pid(req), { ...actor, confirmed: p.confirmed });
  });
  app.post('/runs/:id/reconcile', async (req) => {
    const { ws, actor } = session(req, true);
    const p = z
      .object({ receipt: z.string().uuid(), messageId: z.string().regex(/^om_[a-zA-Z0-9]+$/) })
      .parse(req.body);
    return tx(ws, (db) => reconcile(db, ws, pid(req), p.receipt, p.messageId, actor.id));
  });
  let stop: (() => void) | undefined;
  if (opts.startWorker !== false) {
    app.addHook('onReady', async () => {
      const installed = (await query("SELECT to_regclass('research_products') AS ready")).rows[0]?.ready;
      if (installed)
        stop = startResearchWorker(
          { tx },
          async () => (await query('SELECT id FROM workspaces')).rows.map((r) => String(r.id)),
        );
    });
    app.addHook('onClose', async () => stop?.());
  }
}
