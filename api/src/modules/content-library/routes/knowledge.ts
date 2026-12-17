import { bootstrapStorylines, pauseAutomation } from '../storylines/bootstrap.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { assessAssets, healAsset, pendingResplits, readDiscussionReview } from '../quality/repository.js';
import { authenticate } from '../../../middleware/auth.js';
import { EgressBlockedError } from '../../../kernel/egress/index.js';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { createNode, listNodes, renameNode, setDocumentPin } from '../taxonomy/nodes.js';

export async function knowledgeRequest<T>(req: FastifyRequest, reply: FastifyReply, run: (ws: string) => Promise<T>) {
  // 投影视图随资产实时变化，禁止一切 HTTP 缓存以免浏览器渲染过期投影。
  reply.header('cache-control', 'no-store');
  const requested = (req.query as { workspaceId?: string } | undefined)?.workspaceId;
  if (requested && req.auth?.workspace && requested !== req.auth.workspace.id)
    return reply.code(403).send({ message: '请求的工作区与当前会话不一致' });
  const workspaceId = req.auth?.workspace?.id;
  if (!workspaceId) return reply.code(403).send({ message: '请选择工作区' });
  try {
    const result = await run(workspaceId);
    if (result === undefined) return reply.code(404).send({ message: '记录不存在' });
    return result;
  } catch (err) {
    if (err instanceof EgressBlockedError) {
      return reply.code(403).send({ error: 'Egress Blocked', code: err.code, message: err.message, gate: err.gate });
    }
    if (err instanceof z.ZodError) return reply.code(400).send({ message: '请求参数无效', issues: err.issues });
    const code = (err as { code?: string }).code;
    if (code === '23505') return reply.code(409).send({ message: '记录已存在' });
    if (['23503','23514','22P02'].includes(code ?? '')) return reply.code(400).send({ message: '无效的层级、文档或标识符' });
    throw err;
  }
}

export function inKnowledgeWorkspace<T>(req: FastifyRequest, reply: FastifyReply,
  run: (db: PoolClient, workspaceId: string) => Promise<T>) {
  return knowledgeRequest(req, reply, ws => withWorkspaceTx(ws, db => run(db, ws)));
}

import { addFacet, listFacets, decideReview, listReviews } from '../facets/repository.js';
import { searchKnowledge, KNOWLEDGE_SOURCE_KINDS } from '../retrieval/knowledgeSearch.js';
import { loadConsensusGraph } from '../retrieval/consensusGraph.js';
import { getDomainCausality, getLineCausality } from '../storylines/causalityRepository.js';
import { explainLineCausality, getDomainCausalGraph } from '../storylines/causalityExplain.js';
import { domainSharedMembers, prepareSubjectCausality, subjectCausality } from '../storylines/subjectCausality.js';
import { assignStorylineTopic, readStorylineEvidence } from '../storylines/topics.js';
import { readStorylineGoal, upsertStorylineGoal } from '../storylines/goalStore.js';
import { synthesizeStorylineByKey } from '../storylines/synthesis.js';
import { generateStorylineInfographicByKey } from '../storylines/infographic.js';
import { analyzeDiscussionByAssetId } from '../discussions/deepAnalysis.js';
import { readStorylineDiagnostics } from '../storylines/diagnosticRepository.js';
import { readAggregation } from '../storylines/aggregationRepository.js';
import { routerLlm } from '../storylines/routerLlm.js';
import { listQcDaily, runRecordedQc } from '../qc/runner.js';
import { QC_DIMENSIONS } from '../qc/dimensions.js';
import { registerGoldQc } from './goldQc.js';
import { registerTopicCandidates } from './topicCandidates.js';
import { registerStorylineReorg } from './storylineReorg.js';
import { registerDiscussionAnalysis } from './discussionAnalysis.js';
import type { LLMAdapter } from '../types.js';
import { buildCapabilityMatrix, linkDocumentCapability, listCellDocuments, unlinkDocumentCapability } from '../matrix/capabilityMatrix.js';
import { moveSubjectToDomain, createSubjectEntry, renameSubjectEntry } from '../views/mutations.js';
import {
  addWorkspaceRegistryAlias,
  createWorkspaceRegistryEntry,
  decideWorkspaceRegistryEntry,
  listWorkspaceRegistryEntries,
} from '../views/registryAdmin.js';

const nodeName = z.string().trim().min(1).max(250);
const facetKind = z.enum(['program','city','party']);
const facetQuery = z.object({ kind: facetKind.optional(), value: nodeName.optional(), assetId: z.string().optional() });
const nodeInput = z.object({
  name: nodeName, kind: z.enum(['domain','capability','concept']),
  parentId: z.string().uuid().optional(), sourceAssetId: z.string().min(1).max(50).optional(),
});

export async function knowledgeRoutes(app: FastifyInstance, opts: { llm?: LLMAdapter } = {}) {
  const llm = opts.llm ?? routerLlm;
  app.addHook('preHandler', authenticate);
  registerDiscussionAnalysis(app, opts.llm);
  registerTopicCandidates(app, opts.llm);
  registerStorylineReorg(app);
  const assetId = z.string().min(1).max(50);
  app.post('/quality/scores', (req, reply) => knowledgeRequest(req, reply, ws => {
    const { ids } = z.object({ ids: z.array(assetId).min(1).max(200) }).parse(req.body);
    return assessAssets(ws, ids, llm);
  }));
  app.post<{ Params: { id: string } }>('/quality/discussions/:id/heal', (req, reply) =>
    knowledgeRequest(req, reply, ws => healAsset(ws, assetId.parse(req.params.id), llm)));
  app.get<{ Params: { id: string } }>('/quality/discussions/:id', (req, reply) =>
    inKnowledgeWorkspace(req, reply, (db, ws) => readDiscussionReview(db, ws, assetId.parse(req.params.id))));
  app.get('/quality/resplits', (req, reply) => inKnowledgeWorkspace(req, reply, pendingResplits));
  app.get('/facets', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const q = facetQuery.parse(req.query);
    return listFacets(db, ws, q.assetId, q.kind, q.value);
  }));
  app.post<{ Params: { id: string } }>('/documents/:id/facets', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const facet = z.object({ kind: facetKind, value: nodeName }).parse(req.body);
    return addFacet(db, ws, req.params.id, facet.kind, facet.value);
  }));
  app.get('/entity-reviews', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const q = z.object({ status: z.enum(['pending','confirmed','rejected']).default('pending') }).parse(req.query);
    return listReviews(db, ws, q.status);
  }));
  app.patch<{ Params: { id: string } }>('/entity-reviews/:id', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const { status } = z.object({ status: z.enum(['confirmed','rejected']) }).parse(req.body);
    return decideReview(db, ws, req.params.id, status);
  }));
  app.get('/taxonomy/nodes', (req, reply) => inKnowledgeWorkspace(req, reply, listNodes));
  app.post('/taxonomy/nodes', (req, reply) => inKnowledgeWorkspace(req, reply,
    (db, ws) => createNode(db, ws, nodeInput.parse(req.body))));
  app.patch<{ Params: { id: string } }>('/taxonomy/nodes/:id', (req, reply) => inKnowledgeWorkspace(req, reply,
    (db, ws) => renameNode(db, ws, req.params.id, z.object({ name: nodeName }).parse(req.body).name)));
  // 专家库 × 内容库跨源检索 + 共识 / 分歧图（ADR-006 P4.6）
  const searchQuery = z.object({
    q: z.string().trim().min(1).max(200),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    sources: z.string().optional().transform((v) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean) : undefined))
      .pipe(z.array(z.enum(KNOWLEDGE_SOURCE_KINDS as [string, ...string[]])).optional()),
  });
  app.get('/search', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const q = searchQuery.parse(req.query);
    return searchKnowledge(db, ws, { query: q.q, limit: q.limit, sources: q.sources as any });
  }));
  app.get('/consensus', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) =>
    loadConsensusGraph(db, ws, z.object({ q: z.string().trim().min(1).max(200) }).parse(req.query).q)));

  app.patch('/storylines/automation', (req, reply) => {
    const role = req.auth?.workspace?.role;
    if (role !== 'owner' && role !== 'admin') return reply.code(403).send({ message: '需要工作区管理权限' });
    return inKnowledgeWorkspace(req, reply, (db, ws) => {
      const { paused } = z.object({ paused: z.boolean() }).strict().parse(req.body);
      return pauseAutomation(db, ws, paused);
    });
  });
  app.post('/storylines/bootstrap', (req, reply) => {
    const role = req.auth?.workspace?.role;
    if (role !== 'owner' && role !== 'admin') return reply.code(403).send({ message: '需要工作区管理权限' });
    return inKnowledgeWorkspace(req, reply, (db, ws) => {
      const { apply, pilotScopeId, mode } = z.object({
        apply: z.boolean().default(false),
        pilotScopeId: z.string().uuid().optional(),
        mode: z.enum(['combined', 'growth-only']).default('combined'),
      }).strict().parse(req.body ?? {});
      return bootstrapStorylines(db, ws, apply, pilotScopeId?.toLowerCase(), mode);
    });
  });
  app.get('/storylines/diagnostics', (req, reply) => inKnowledgeWorkspace(req, reply, async (db, ws) => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { scopeId, source } = z.object({
      scopeId: z.string().uuid().optional(), source: z.enum(['document','meeting_question','discussion','meeting_signal']).optional(),
    }).parse(req.query);
    return readStorylineDiagnostics(db, ws, scopeId ?? null, new Date(), source ? [source] : undefined);
  }));
  app.get('/storylines/aggregation', (req, reply) => inKnowledgeWorkspace(req, reply, async (db, ws) => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { scopeId } = z.object({ scopeId: z.string().uuid().optional() }).parse(req.query);
    return readAggregation(db, ws, scopeId ?? null);
  }));
  app.get<{ Params: { id: string } }>('/storylines/:id/members', (req, reply) =>
    inKnowledgeWorkspace(req, reply, (db, ws) => readStorylineEvidence(db, ws, z.string().uuid().parse(req.params.id))));
  app.patch<{ Params: { id: string } }>('/storylines/:id/topic', (req, reply) =>
    inKnowledgeWorkspace(req, reply, async (db, ws) => {
      const id = z.string().uuid().parse(req.params.id);
      const { topicId } = z.object({ topicId: z.string().uuid().nullable() }).parse(req.body);
      await assignStorylineTopic(db, ws, id, topicId, 'manual');
      return readStorylineEvidence(db, ws, id);
    }));
  // 因果 A：确定性时序（ADR-006 P5.1）
  app.get<{ Params: { id: string } }>('/storylines/:id/causality', (req, reply) => inKnowledgeWorkspace(req, reply,
    (db, ws) => getLineCausality(db, ws, z.string().uuid().parse(req.params.id))));
  app.get('/causality/domain', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const q = z.object({
      scopeId: z.string().uuid().optional(),
      toleranceDays: z.coerce.number().min(0).max(90).optional(),
    }).parse(req.query);
    return getDomainCausality(db, ws, q.scopeId ?? null, { handoffToleranceDays: q.toleranceDays });
  }));

  // 因果 B：LLM 机制解释（💰，按 memberHash 缓存）+ 域级因果图（只读缓存）（ADR-006 P5.2）
  app.post<{ Params: { id: string } }>('/storylines/:id/causality/explain', (req, reply) => knowledgeRequest(req, reply, ws => {
    // Release each read transaction before the separate, durable model reservation.
    const db = { query: (sql: string, params?: any[]) => withWorkspaceTx(ws, client => client.query(sql, params)) };
    return explainLineCausality(db, llm, ws, z.string().uuid().parse(req.params.id));
  }));
  app.get('/causality/domain/graph', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const q = z.object({
      scopeId: z.string().uuid().optional(),
      toleranceDays: z.coerce.number().min(0).max(90).optional(),
    }).parse(req.query);
    return getDomainCausalGraph(db, ws, q.scopeId ?? null, { handoffToleranceDays: q.toleranceDays });
  }));

  const causalScope = (req: FastifyRequest) => z.object({ scopeId: z.string().uuid().optional() }).parse(req.query).scopeId ?? null;
  app.get('/causality/domain/memberships', (req, reply) => inKnowledgeWorkspace(req, reply,
    (db, ws) => domainSharedMembers(db, ws, causalScope(req))));
  app.get<{ Params: { id: string } }>('/causality/subjects/:id', (req, reply) => inKnowledgeWorkspace(req, reply, async (db, ws) => {
    const basis = await prepareSubjectCausality(db, ws, z.string().uuid().parse(req.params.id), causalScope(req));
    return basis && subjectCausality(basis, llm, db);
  }));
  app.post<{ Params: { id: string } }>('/causality/subjects/:id/explain', (req, reply) => knowledgeRequest(req, reply, async ws => {
    const basis = await withWorkspaceTx(ws, db => prepareSubjectCausality(db, ws, z.string().uuid().parse(req.params.id), causalScope(req)));
    return basis && subjectCausality(basis, llm);
  }));

  // pipelineQC 每日体检卡（ADR-006 P5.4）
  registerGoldQc(app);
  app.get('/qc/daily', (req, reply) => inKnowledgeWorkspace(req, reply, async (db, ws) => ({
    dimensions: QC_DIMENSIONS,
    days: await listQcDaily(db, ws, z.object({ days: z.coerce.number().int().min(1).max(90).default(14) }).parse(req.query).days),
  })));
  app.post('/qc/run', (req, reply) => knowledgeRequest(req, reply, ws => runRecordedQc(ws, new Date(), withWorkspaceTx)));

  // 能力 × 项目矩阵（ADR-006 P4.5）
  app.get('/matrix/capability-project', (req, reply) => inKnowledgeWorkspace(req, reply, buildCapabilityMatrix));
  app.get('/matrix/cell', (req, reply) => inKnowledgeWorkspace(req, reply, async (db, ws) => {
    const q = z.object({ capabilityId: z.string().uuid(), projectKey: z.string().min(1).max(300) }).parse(req.query);
    const matrix = await buildCapabilityMatrix(db, ws);
    const cell = matrix.rows.find((r) => r.capabilityId === q.capabilityId)?.cells.find((c) => c.projectKey === q.projectKey);
    if (!cell) return undefined;
    return { ...cell, documents: await listCellDocuments(db, ws, cell.assetIds) };
  }));
  app.post<{ Params: { id: string } }>('/documents/:id/capabilities', (req, reply) => inKnowledgeWorkspace(req, reply,
    (db, ws) => linkDocumentCapability(db, ws, req.params.id, z.object({ nodeId: z.string().uuid() }).parse(req.body).nodeId)));
  app.delete<{ Params: { id: string; nodeId: string } }>('/documents/:id/capabilities/:nodeId', (req, reply) =>
    inKnowledgeWorkspace(req, reply, (db, ws) => unlinkDocumentCapability(db, ws, req.params.id, req.params.nodeId)));
  app.patch<{ Params: { id: string } }>('/documents/:id/pin', (req, reply) => inKnowledgeWorkspace(req, reply,
    (db, ws) => setDocumentPin(db, ws, req.params.id, z.object({ pinned: z.boolean() }).parse(req.body).pinned)));

  // A3.3 图谱人工操作：新建主体（confirmed + 重名 409；可选初始领域，同一事务原子完成）
  app.post('/subjects', (req, reply) => inKnowledgeWorkspace(req, reply, async (db, ws) => {
    const body = z.object({ name: nodeName, domainId: z.string().uuid().optional() }).strict().parse(req.body);
    const created = await createSubjectEntry(db, ws, body.name);
    if (!created) {
      reply.status(409);
      return { error: 'Conflict', message: `已存在同名主体「${body.name}」`, code: 'SUBJECT_EXISTS' };
    }
    let domain: Awaited<ReturnType<typeof moveSubjectToDomain>> | undefined;
    if (body.domainId) {
      domain = await moveSubjectToDomain(db, ws, created.id, body.domainId);
      if (!domain) {
        // 领域不存在：抛错回滚整个事务，避免留下未归域的半成品主体
        throw Object.assign(new Error('目标领域不存在'), { statusCode: 404 });
      }
    }
    return { id: created.id, name: created.name, domain: domain ?? null };
  }));

  // A3.3 图谱人工操作：改主体（走 kernel/registry）与移领域（写 content_dashboard_config override）
  app.patch<{ Params: { id: string } }>('/subjects/:id', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) =>
    renameSubjectEntry(db, ws, z.string().uuid().parse(req.params.id), z.object({ name: nodeName }).parse(req.body).name)));
  app.patch<{ Params: { id: string } }>('/subjects/:id/domain', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) =>
    moveSubjectToDomain(db, ws, z.string().uuid().parse(req.params.id), z.object({ domainId: nodeName }).parse(req.body).domainId)));

  // A3.4 故事线目标读写与人工确认（confirmed=true 后重跑不覆盖）
  app.get<{ Params: { id: string } }>('/storylines/:id/goal', (req, reply) => inKnowledgeWorkspace(req, reply, async (db, ws) => {
    const key = z.string().trim().min(1).max(200).parse(req.params.id);
    return { goal: await readStorylineGoal(db, ws, key) };
  }));
  app.patch<{ Params: { id: string } }>('/storylines/:id/goal', (req, reply) => inKnowledgeWorkspace(req, reply, async (db, ws) => {
    const key = z.string().trim().min(1).max(200).parse(req.params.id);
    const body = z.object({ goal: z.string().trim().min(1).max(2000), confirmed: z.boolean().default(true) }).parse(req.body);
    return upsertStorylineGoal(db, ws, key, {
      goal: body.goal,
      confirmed: body.confirmed,
      source: 'manual',
      updatedBy: req.auth?.user?.id ?? 'manual',
    });
  }));

  // A4.2 故事线综述（走 A4.1 开关与配额，文档优先复用预计算，人工确认目标不覆盖）
  app.post<{ Params: { id: string } }>('/storylines/:id/synthesize', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const key = z.string().trim().min(1).max(200).parse(req.params.id);
    const q = z.object({ scopeId: z.string().uuid().optional() }).parse(req.query);
    return synthesizeStorylineByKey(db, ws, key, { scopeId: q.scopeId ?? null });
  }));

  // A4.5 讨论深挖（走 A4.1 discussion_analysis 开关与缓存，关闭时确定性降级 + 相关文档匹配）
  app.post<{ Params: { id: string } }>('/discussions/:id/analyze', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const id = z.string().trim().min(1).max(200).parse(req.params.id);
    return analyzeDiscussionByAssetId(db, ws, id);
  }));

  // A4.6 一键信息图（强制走 kernel/egress 外发门禁，商密未经人工二次确认 403 拦截且 0 调用）
  app.post<{ Params: { id: string } }>('/storylines/:id/infographic', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const key = z.string().trim().min(1).max(200).parse(req.params.id);
    const body = z.object({
      scopeId: z.string().uuid().optional().nullable(),
      humanConfirmed: z.boolean().optional(),
      confirmationReason: z.string().max(500).optional().nullable(),
    }).parse(req.body ?? {});
    const actor = req.auth?.user?.email || req.auth?.user?.id || 'api-key';
    return generateStorylineInfographicByKey(db, ws, key, {
      scopeId: body.scopeId ?? null,
      actorId: actor,
      humanConfirmed: Boolean(body.humanConfirmed),
      confirmedBy: body.humanConfirmed ? actor : null,
      confirmationReason: body.confirmationReason ?? null,
    });
  }));

  // A3.6 概念 / 路由注册表管理入口（写入均委托 kernel/registry 公开接口）
  app.get('/registry/entries', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const q = z.object({
      kind: z.enum(['axis', 'topic', 'entity']).optional(),
      state: z.enum(['candidate', 'confirmed', 'rejected', 'merged']).optional(),
      q: z.string().trim().max(200).optional(),
      limit: z.coerce.number().int().min(1).max(500).default(200),
    }).parse(req.query);
    return listWorkspaceRegistryEntries(db, ws, q);
  }));
  app.post('/registry/entries', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const body = z.object({
      kind: z.enum(['axis', 'topic', 'entity']),
      name: nodeName,
      axis: z.enum(['people', 'projects', 'knowledge']).optional(),
      parentId: z.string().uuid().optional(),
      state: z.enum(['candidate', 'confirmed']).default('confirmed'),
    }).parse(req.body);
    return createWorkspaceRegistryEntry(db, ws, body);
  }));
  app.patch<{ Params: { id: string } }>('/registry/entries/:id/decision', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const id = z.string().uuid().parse(req.params.id);
    const { state } = z.object({ state: z.enum(['confirmed', 'rejected']) }).parse(req.body);
    return decideWorkspaceRegistryEntry(db, ws, id, state);
  }));
  app.post<{ Params: { id: string } }>('/registry/entries/:id/aliases', (req, reply) => inKnowledgeWorkspace(req, reply, (db, ws) => {
    const id = z.string().uuid().parse(req.params.id);
    const { alias } = z.object({ alias: nodeName }).parse(req.body);
    return addWorkspaceRegistryAlias(db, ws, id, alias);
  }));
}
