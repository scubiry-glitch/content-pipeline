import { registerReadingReview } from './readingReview.js';
import { registerStorylineAsk } from './storylineAsk.js';
import {bundleProjection,bundlePage} from '../views/bundle.js';
import { angleStory,storyPage } from '../views/angleStory.js';
import {loadBaseProjection} from '../views/projection.js';
import { readFocus } from '../views/storylineFocus.js';
import { readBoard, readLineExecution } from '../views/storylineBoard.js';
import { resolveLine } from '../storylines/identity.js';
import { applyOwnershipReview, ownershipReview } from '../storylines/ownershipReview.js';
import { registerInfographic } from './infographic.js';
import type { InfographicRenderer } from '../infographics/renderer.js';
import { boardDimensions, goalBoard } from '../views/goalBoard.js';
import { okrCoverage } from '../views/okrCoverage.js';
import { editorialReady } from '../storylines/editorial.js';
import { nodeEvidence } from '../views/nodeEvidence.js';
import { documentDateRange, withinDocumentDateRange } from '../views/documentDateRange.js';
import { registerOverview } from './overview.js';
import { registerOperations } from './operations.js';
import { registerDocumentDelete } from './documentDelete.js';
import { registerArchiveSettings } from './archiveSettings.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { authenticate } from '../../../middleware/auth.js';
import { sourceKey } from '../storylines/aggregation.js';
import { timeline, timelineAxis } from '../views/timeline.js';
import { registerTimelineRules } from './timelineRules.js';
import { discussionChains, discussionRuleView } from '../views/discussionChains.js';
import { registrySubjectDomainReady } from '../../../kernel/registry/index.js';
import { graphAssignmentsReady } from '../storylines/subjectAssignments.js';
import { registerGraphActions } from './graphActions.js';
import { knowledgePivot, pivotDimensions } from '../views/pivot.js';
import { knowledgeAttention, knowledgeAttentionEvidence } from '../views/attention.js';
import { angleId } from '../storylines/anglePreferences.js';
import { anglePage } from '../views/storylineAngles.js';
import { registerAngleRoutes } from './angleRoutes.js';
import { indexState, readPerspectives } from '../views/storylinePerspectives.js';
import { storylinePage } from '../views/storylinePage.js';
import { storyCards, storyStream, storylineDetail } from '../views/storylineDetail.js';
import { registerStorylineEdits } from './storylineEdits.js';
import { lineSummary, loadKnowledgeProjection, type KnowledgeProjection } from '../views/projection.js';
import { inKnowledgeWorkspace } from './knowledge.js';
import type { LLMAdapter } from '../types.js';
import { registerStorylineSummary } from './storylineSummary.js';
import { registerStorylineStages } from './storylineStages.js';

const kind = z.enum(['document', 'meeting_question', 'discussion', 'meeting_signal']);
const common = z.object({
  workspaceId: z.string().uuid().optional(),
  scopeId: z.string().uuid().optional(),
  source: kind.optional(),
});
const listing = common.extend({
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(2147483647).default(0),
});
const pivot = common.extend({
  row: z.enum(pivotDimensions).default('subject'),
  col: z.enum(pivotDimensions).default('nodeType'),
  months: z.coerce.number().int().min(0).max(120).default(12),
});
const nodeDetail = common.extend({ kind });
const idOf = (req: FastifyRequest) => z.object({ id: z.string().min(1) }).parse(req.params).id;
export async function knowledgeViewRoutes(app: FastifyInstance, opts: { llm?: LLMAdapter; infographicRenderer?: InfographicRenderer } = {}) {
  app.addHook('preHandler', authenticate);
  function register<T extends z.ZodRawShape>(
    path: string,
    schema: z.ZodObject<T>,
    read: (p: KnowledgeProjection, q: z.output<z.ZodObject<T>>, req: FastifyRequest, db: PoolClient, workspaceId: string) => unknown,
  ) {
    app.get(path, (req, reply) => {
      // 投影视图随资产实时变化，禁止一切 HTTP 缓存以免浏览器渲染过期投影。
      reply.header('cache-control', 'no-store');
      return inKnowledgeWorkspace(req, reply, async (db, ws) => {
        await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const query = schema.strict().parse(req.query);
        const { scopeId, source } = common.parse(query);
        const focus = path === '/storylines/focus';
        if (scopeId) {
          const sql = 'SELECT 1 FROM mn_scopes WHERE id=$1 AND workspace_id=$2';
          const scope = await db.query(focus ? sql + " AND status='active'" : sql, [scopeId, ws]);
          if (!scope.rows.length) return undefined;
        }
        const meetingOnly = focus || ('meetingOnly' in query && query.meetingOnly === 'true');
        if (source && meetingOnly) return reply.code(400).send({ message: '来源筛选不能同时指定' });
        const ref=path.startsWith('/storylines/:id')?idOf(req):'';
        const virtual=/^angle:[a-f0-9]{64}$/.test(ref);
        const load=virtual||path==='/storylines/angles/:id'?loadBaseProjection:loadKnowledgeProjection;
        let projection = await load(db, ws, scopeId ?? null, source, meetingOnly);
        if(virtual){
          const actor=req.auth?.user?.id;
          if(!actor||req.auth?.via==='api-key')return;
          const bundle=await bundleProjection(db,ws,scopeId??null,projection,ref.slice(6),actor);
          const result=bundle??(await angleStory(db,ws,scopeId??null,projection,ref.slice(6),actor,opts.llm))?.projection;
          if(!result)return;
          projection=result;
        }
        return read(projection, query, req, db, ws);
      });
    });
  }
  registerOverview(app);
  registerOperations(app);
  registerDocumentDelete(app);
  registerArchiveSettings(app);
  registerGraphActions(app);
  registerStorylineEdits(app);
  registerStorylineSummary(app, opts.llm);
  registerStorylineStages(app, opts.llm);
  registerInfographic(app, opts.infographicRenderer);
  registerTimelineRules(app);
  registerAngleRoutes(app, opts.llm);
  registerReadingReview(app);
  registerStorylineAsk(app);
  register('/storylines/angles/:id', listing.extend({ first: z.string().min(1).max(1024).optional(),aggregate:z.literal('1').optional() }),
    async (p, q, req, db, ws) => {
      const id=angleId.parse(idOf(req));
      if(q.aggregate){
        const actor=req.auth?.user?.id;
        if(!actor||req.auth?.via==='api-key')return;
        const composite=await bundlePage(db,ws,q.scopeId??null,p,id,actor,q);
        if(composite)return composite;
        const page=await storyPage(db,ws,p,id,q,actor,['owner','admin'].includes(req.auth?.workspace?.role??''),opts.llm);
        if(page)return page;
      }
      const legacy=await anglePage(db,ws,p,id,q,opts.llm);
      return q.aggregate&&legacy?.data.angle.kind==='business'?undefined:legacy;
    });
  register('/graph', common, async (p, q, req, db, ws) => ({
    data: {
      domains: p.domains,
      subjects: p.subjects,
      topics: p.topics,
      groups: p.groups,
      lines: p.lines.map(lineSummary),
      indexChoices: Object.fromEntries(await indexState(db, ws, q.scopeId ?? null, p)),
      canIndex: ['owner', 'admin'].includes(req.auth?.workspace?.role ?? ''),
      diagnostics: p.counts,
      reviewCount: p.reviewCount,
      editing: {
        subjects: p.graphCatalog.subjects, domains: p.graphCatalog.domains,
        moveLine: await graphAssignmentsReady(db), moveDomain: await registrySubjectDomainReady(db),
      },
    },
    meta: p.meta(p.nodes),
  }));
  register('/okr-coverage', common, (p, _q, _req, db, ws) => okrCoverage(db, ws, p));
  register('/okr-coverage/:objectiveId/:krId', common, async (p, _q, req, db, ws) => {
    const { objectiveId, krId } = z.object({ objectiveId: z.string(), krId: z.string() }).parse(req.params);
    const view = await okrCoverage(db, ws, p);
    const kr = view.data.objectives.find(o => o.id === objectiveId)?.krs.find(k => k.id === krId);
    if (kr) return { data: { id: kr.id, status: kr.status, linkCount: kr.linkCount } };
  });
  register('/goal-board', common.extend({
    section: z.enum(['goals','tensions','facts']).default('goals'),
    severity: z.enum(['high','all']).default('high'), dimension: z.enum(boardDimensions).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(25), offset: z.coerce.number().int().min(0).max(2147483647).default(0),
  }), (p, q, _req, db, ws) => goalBoard(db, ws, q.scopeId ?? null, p, q));
  const stories = listing.extend({ tier: z.enum(['high', 'mid', 'low']).optional() });
  register('/storylines/focus', common.omit({source:true}), (p, q, _req, db, ws) =>
    readFocus(db, ws, p, q.scopeId));
  register('/storylines/board', listing.extend({
    meetingOnly: z.literal('true').optional(),
    since: z.string().datetime({ offset: true }).optional(), first: z.string().min(1).max(200).optional(),
  }), (p,q,_req,db,ws) => readBoard(db,ws,p,q));
  register('/storylines/perspectives', listing.omit({ source: true, q: true }).extend({
    lens: z.enum(['index', 'discovery', 'leads', 'reading']).optional(),
    basis: z.enum(['change', 'recurring']).optional(),
    first: z.string().min(1).max(1024).optional(),
  }), (p, q, _req, db, ws) => readPerspectives(db, ws, p, q));
  register('/storylines/stream', stories, (p, q) => storyStream(p, q));
  register('/storylines', stories.extend({
    order: z.literal('members').optional(),
    catalog: z.literal('main').optional(),
    first: z.string().min(1).max(1024).optional(),
  }), (p, q, _req, _db, ws) => {
    const found = q.first ? resolveLine(ws, p.lines, q.first, p.aliases) : undefined;
    const data = storylinePage(storyCards(p), { ...q, first: found?.line?.key ?? q.first });
    const keys = new Set(data.items.map(l => l.key));
    return { data: { ...data, resolvedKey: found?.line?.key, choices: found?.choices?.map(key => ({ key, label: p.lines.find(l => l.key === key)?.label })) }, meta: p.meta(p.lines.filter(l => keys.has(l.key)).flatMap(l => l.members)) };
  });
  register('/storylines/:id/execution', common.extend({
    since: z.string().datetime({ offset: true }).optional(),
    meetingOnly: z.literal('true').optional(),
  }), (p, q, req, db, ws) => readLineExecution(db, ws, p, idOf(req), q));
  register('/storylines/:id/detail', common.extend({ evolution: z.literal('true').optional() }), (p, q, req, db, ws) => {
    const { line, choices } = resolveLine(ws, p.lines, idOf(req), p.aliases);
    if (choices?.length) return { data: { choices }, meta: p.meta([]) };
    if (line) return storylineDetail(db, ws, q.scopeId ?? null, p, line,
      q.evolution ? { source: q.source, provider: opts.llm } : undefined);
  });
  register('/storylines/:id', common, (p, _q, req, _db, ws) => {
    const { line, choices } = resolveLine(ws, p.lines, idOf(req), p.aliases);
    if (choices?.length) return { data: { choices }, meta: p.meta([]) };
    if (!line) return undefined;
    const keys = new Set(line.members.flatMap((m) => m.origins));
    return { data: { ...line, members: line.members.map(m => { const n = p.nodeByKey.get(sourceKey(m))!; return { ...m, title: n.title, at: n.at }; }), origins: p.origins.filter((o) => keys.has(o.key)) }, meta: p.meta(line.members) };
  });
  register('/pivot', pivot, (p, q) => knowledgePivot(p, q.row, q.col, { months: q.months }));
  register('/attention', common.extend({ weeks: z.coerce.number().int().min(4).max(52).default(12) }), (p, q) =>
    knowledgeAttention(p, { weeks: q.weeks }));
  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();
  register('/attention/evidence', common.extend({
    line: z.string().min(1).optional(), group: z.string().min(1).optional(),
    unrouted: z.enum(['1']).optional(), from: day, to: day,
  }), (p, q) => {
    if ([q.line, q.group, q.unrouted].filter(Boolean).length !== 1)
      throw new z.ZodError([{ code: 'custom', path: ['line'], message: '需要且只能指定 line、group、unrouted 之一' }]);
    return knowledgeAttentionEvidence(p, { ...q, unrouted: q.unrouted === '1' });
  });
  register('/timeline', common, timeline);
  register('/timeline/axis', common, (p, q, _req, db, ws) => timelineAxis(db, ws, q.scopeId ?? null, p));
  const discussions = common.extend({ source: z.literal('discussion').default('discussion') });
  register('/timeline/rules', discussions, (p, _q, _req, db, ws) => discussionRuleView(db, ws, p));
  register('/timeline/chains', discussions,
    (p, _q, _req, db, ws) => discussionChains(db, ws, p));
  const documents = listing
    .omit({ source: true })
    .extend({
      tier: z.enum(['low', 'mid', 'high']).optional(),
      membership: z.enum(['assigned', 'unassigned']).optional(),
      pinned: z.enum(['true', 'false']).optional(),
      ...documentDateRange,
    });
  const ownershipScope = common.omit({ source: true });
  register('/documents/ownership-review', ownershipScope, async (p, q, _req, db, ws) => {
    const review = await ownershipReview(db, ws, q.scopeId ?? null, p);
    return {
      data: { ...review, editable: await editorialReady(db) },
      meta: p.meta(p.nodes.filter((n) => n.kind === 'document')),
    };
  });
  app.post('/documents/ownership-review', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      await db.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
      const { scopeId } = ownershipScope.strict().parse(req.query);
      const { fingerprint } = z
        .object({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/) })
        .strict()
        .parse(req.body);
      if (
        scopeId &&
        !(await db.query('SELECT 1 FROM mn_scopes WHERE workspace_id=$1 AND id=$2', [ws, scopeId])).rows.length
      )
        return undefined;
      if (!(await editorialReady(db))) throw Object.assign(new Error('故事线编辑尚未启用'), { statusCode: 409 });
      return applyOwnershipReview(db, ws, scopeId ?? null, fingerprint);
    }).catch((err: Error & { code?: string }) => {
      if (err.code === '40001') return reply.code(409).send({ message: '复核期间资料已变化，请刷新后重试' });
      throw err;
    }),
  );
  register('/documents', documents, async (p, q, _req, db, ws) => {
    const search = q.q?.toLowerCase();
    // 工程工艺件（prompt/sha256/渲染检查等）不参与故事线归属，从"待归属"队列排除。
    const artifacts = q.membership === 'unassigned'
      ? new Set((await db.query(`SELECT a.id FROM assets a WHERE a.workspace_id=$1 AND a.is_deleted IS NOT TRUE AND a.metadata->'archive'->>'category' IN ('artifact','personal')`, [ws])).rows.map((r: { id: string }) => r.id))
      : null;
    const matched = p.nodes.filter(
      (n) =>
        n.kind === 'document' &&
        (!search || n.title.toLowerCase().includes(search) || n.id === q.q) &&
        (!q.tier || (n.signalTier === 'medium' ? 'mid' : n.signalTier) === q.tier) &&
        (!q.membership || (q.membership === 'assigned') === !!n.lineKeys.length) &&
        (!artifacts || !artifacts.has(n.id)) &&
        (q.pinned === undefined || n.pinned === (q.pinned === 'true')) &&
        withinDocumentDateRange(n.at, q),
    );
    const items = matched.slice(q.offset, q.offset + q.limit);
    const keys = new Set(items.flatMap((item) => item.lineKeys));
    return {
      data: {
        items,
        total: matched.length,
        offset: q.offset,
        limit: q.limit,
        editable: await editorialReady(db),
        lines: p.lines.filter((line) => keys.has(line.key)).map(({ key, label }) => ({ key, label })),
      },
      meta: p.meta(items),
    };
  });
  register('/nodes/:id/evidence', nodeDetail.omit({ source: true }), (p, q, req, db, ws) => {
    const node = p.nodeByKey.get(sourceKey({ kind: q.kind, id: idOf(req) }));
    return node && nodeEvidence(db, ws, p, node);
  });
  register('/nodes', listing, (p, q) => {
    const matched = p.nodes.filter((n) => !q.q || n.id === q.q || n.title.toLowerCase().includes(q.q.toLowerCase()));
    const items = matched.slice(q.offset, q.offset + q.limit);
    return { data: { items, total: matched.length, limit: q.limit, offset: q.offset }, meta: p.meta(items) };
  });
  register('/nodes/:id', nodeDetail, (p, q, req) => {
    const n = p.nodeByKey.get(sourceKey({ kind: q.kind, id: idOf(req) }));
    return n && { data: n, meta: p.meta([n]) };
  });
}
