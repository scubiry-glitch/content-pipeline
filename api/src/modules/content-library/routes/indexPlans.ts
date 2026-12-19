import { lineId } from '../storylines/identity.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { digest } from '../storylines/issues.js';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { evaluateEgressGate } from '../../../kernel/egress/index.js';
import { exchangeTarget } from '../../../config/meetingExchange.js';
import { knowledgeRequest } from './knowledge.js';
import type { LLMAdapter } from '../types.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import { angleId } from '../storylines/anglePreferences.js';
import {
  operations,
  material,
  packet,
  suggestion,
  selectedIds,
  planPrompt,
  strategy,
  studyIds,
} from '../storylines/indexPlan.js';
import { comparePlans, directoryProfile, studyPacket } from '../views/planQuality.js';
import { planCatalog, previewPlan, applyPlan, type PlanContext } from '../views/indexPlan.js';

const path = '/storylines/index-plans';
const query = z
  .object({ workspaceId: z.string().uuid().optional(), scopeId: z.string().uuid().optional() })
  .strict();
const base = z.object({ revision: angleId }).strict();
const preview = base.extend({ operations });
const commit = preview.extend({ confirmed: z.literal(true), check: angleId });
const studyRequest = base.extend({ selected: selectedIds, study: studyIds });
const studyDigest = (revision: string, selected: number[], rows: unknown) =>
  digest(['study', revision, selected, rows]);
const request = base.extend({
  strategy: strategy.default('directory'),
  reference: operations.optional(),
  alternative: operations.optional(),
  inputHash: angleId.optional(),
  study: studyIds.default([]),
  studyCheck: angleId.optional(),
  confirmed: z.literal(true),
  selected: selectedIds,
  feedback: z.string().trim().max(4000),
  previous: operations.or(z.tuple([])),
});
const stale = { message: '目录或证据已变，请刷新后重新预览' };
function context(ws: string, req: FastifyRequest) {
  const actor = req.auth?.user?.id;
  if (!actor || req.auth?.via === 'api-key') return;
  return {
    ws,
    scope: query.parse(req.query).scopeId ?? null,
    actor,
    admin: ['owner', 'admin'].includes(req.auth?.workspace?.role ?? ''),
  };
}
export function registerIndexPlans(app: FastifyInstance, provider?: LLMAdapter) {
  async function snapshot(db: StorylineQueryClient, ctx: PlanContext, write = false) {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ' + (write ? '' : ' READ ONLY'));
    if (
      ctx.scope &&
      !(await db.query('select 1 from mn_scopes where workspace_id=$1 and id=$2', [ctx.ws, ctx.scope])).rows
        .length
    )
      return;
    return planCatalog(db, ctx, provider);
  }
  app.get(path, (req, reply) =>
    knowledgeRequest(req, reply, async (ws) => {
      const ctx = context(ws, req);
      if (!ctx) return reply.code(403).send({ message: '需要个人身份' });
      const c = await withWorkspaceTx(ws, (db) => snapshot(db, ctx));
      if (!c) return;
      return {
        data: {
          items: c.items.map((i) => (i.kind === 'line' ? { ...i, lineId: lineId(ws, i.key) } : i)),
          profile: directoryProfile(c.items),
          material: material(c.items, []),
          revision: c.revision,
          admin: ctx.admin && !!c.links,
          enabled: !exchangeTarget(),
        },
        meta: c.meta,
      };
    }),
  );
  for (const mode of ['preview', 'apply'] as const)
    app.post(path + '/' + mode, (req, reply) =>
      knowledgeRequest(req, reply, async (ws) => {
        const ctx = context(ws, req);
        if (!ctx) return reply.code(403).send({ message: '需要个人身份' });
        const body = mode === 'apply' ? commit.parse(req.body) : preview.parse(req.body);
        if (!ctx.admin && body.operations.some((o) => o.mode !== 'pin' && o.mode !== 'keep'))
          return reply.code(403).send({ message: '需要索引管理权限' });
        return withWorkspaceTx(ws, async (db) => {
          const c = await snapshot(db, ctx, mode === 'apply');
          if (!c || c.revision !== body.revision) return reply.code(409).send(stale);
          const plan = previewPlan(c, body.operations);
          if (!plan) return reply.code(400).send({ message: '请核对来源、拆分条件、重复订阅和目标索引' });
          if (!('check' in body)) return { data: plan.data, meta: c.meta };
          if (plan.data.check !== body.check) return reply.code(409).send(stale);
          return { data: { results: await applyPlan(db, c, body.operations, plan) }, meta: c.meta };
        }).catch((e) => {
          if (e.code === '40001') return reply.code(409).send(stale);
          throw e;
        });
      }),
    );
  app.post(path + '/study', (req, reply) =>
    knowledgeRequest(req, reply, async (ws) => {
      const ctx = context(ws, req);
      if (!ctx) return reply.code(403).send({ message: '需要个人身份' });
      const { revision, selected, study } = studyRequest.parse(req.body);
      const c = await withWorkspaceTx(ws, (db) => snapshot(db, ctx));
      if (!c || revision !== c.revision) return reply.code(409).send(stale);
      const rows = studyPacket(c, selected, study);
      if (!rows?.length || selected.some((id) => !c.items[id - 1]))
        return reply.code(400).send({ message: '请核对补读来源' });
      return { data: { rows, check: studyDigest(revision, selected, rows) }, meta: c.meta };
    }),
  );
  app.post(path + '/suggest', (req, reply) =>
    knowledgeRequest(req, reply, async (ws) => {
      const ctx = context(ws, req);
      if (!ctx || exchangeTarget()) return reply.code(403).send({ message: '当前环境不可用' });
      const body = request.parse(req.body);
      const read = () => withWorkspaceTx(ws, (db) => snapshot(db, ctx));
      const c = await read();
      if (!c || c.revision !== body.revision) return reply.code(409).send(stale);
      const { selected, feedback, previous } = body;
      if (selected.some((id) => !c.items[id - 1])) return reply.code(400).send({ message: '无效来源' });
      const items = packet(c.items, selected);
      if (!items.length) return reply.code(400).send({ message: '没有可用材料' });
      const study = studyPacket(c, selected, body.study);
      if (!study || (study.length && body.studyCheck !== studyDigest(c.revision, selected, study)))
        return reply.code(400).send({ message: '请先核对补读材料' });
      const packetData = material(c.items, selected);
      if (body.alternative && (!feedback || !previous.length))
        return reply.code(400).send({ message: '对照方案仅用于访谈' });
      const stdin = JSON.stringify({
        ...packetData,
        alternative: body.alternative,
        profile: directoryProfile(c.items),
        strategy: body.strategy,
        study,
        selected,
        previous,
        feedback,
      });
      const system = planPrompt(ctx.admin && !!c.links);
      const inputHash = digest([c.revision, system, stdin]);
      if (body.reference && body.inputHash !== inputHash)
        return reply.code(409).send({ message: '复核材料已变，请重新推荐' });
      if (stdin.length > 110000) return reply.code(413).send({ message: '材料过多，请缩小范围' });
      if (reply.raw.destroyed) return reply;
      const gate = await withWorkspaceTx(ws, (db) =>
        evaluateEgressGate(db, {
          workspaceId: ws,
          channel: 'document_enrichment',
          destination: 'content_library/index-plan',
          items: items.map((i) => ({
            id: digest([ws, ctx.scope, c.items[i.id - 1].key]),
            confidentiality: 'secret',
          })),
          payloadSummary: stdin,
          actorId: ctx.actor,
          humanConfirmed: true,
          confirmedBy: ctx.actor,
          confirmationReason: '确认通过问发送索引规划材料及访谈反馈',
        }),
      );
      if (!gate.allowed || !gate.auditId) return reply.code(403).send({ message: '未通过外发检查' });
      const { runFocusedAsk } = await import('../../meeting-notes/index.js');
      if (reply.raw.destroyed) return reply;
      const ctrl = new AbortController();
      const abort = () => ctrl.abort();
      reply.raw.once('close', abort);
      try {
        const result = await runFocusedAsk({
          system,
          stdin,
          signal: ctrl.signal,
        });
        if (result.status !== 'done')
          return reply.code(result.status === 'busy' ? 429 : 502).send({ message: '问未完成，请稍后再试' });
        if ((await read())?.revision !== c.revision) return reply.code(409).send(stale);
        let proposal;
        try {
          proposal = suggestion.parse(
            JSON.parse(result.text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')),
          );
        } catch {}
        const plan =
          proposal &&
          proposal.operations.every((o) => o.reason && (ctx.admin || ['pin', 'keep'].includes(o.mode))) &&
          previewPlan(c, proposal.operations, selected);
        if (!plan) return reply.code(422).send({ message: '建议未通过证据核验，请调整意见后重试' });
        const ops = proposal!.operations;
        const detailed = new Set([...packetData.details.map((i) => i.id), ...body.study]);
        const requests = new Set(proposal!.investigate ?? []);
        if (!studyPacket(c, selected, [...requests]))
          return reply.code(422).send({ message: '补读请求超出所选范围' });
        const rows = plan.data.rows.map((row, i) => {
          const missing = ops[i].mode === 'keep' ? [] : ops[i].sources.filter((id) => !detailed.has(id));
          for (const id of missing) requests.add(id);
          return { ...row, missing };
        });
        return {
          data: {
            ...plan.data,
            rows,
            question: proposal!.question,
            inputHash,
            investigate: [...requests].slice(0, 12),
            preference: feedback ? proposal!.preference : undefined,
            comparison: body.reference && comparePlans(ops, body.reference),
            priorComparison: body.reference && comparePlans(body.reference, ops),
          },
          meta: c.meta,
        };
      } finally {
        reply.raw.off('close', abort);
      }
    }),
  );
}
