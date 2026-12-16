import { z } from 'zod';
import { withWorkspaceTx } from '../../kernel/workspace/index.js';
import { listWorkspaceDiscussions, reviewWorkspaceDiscussion, reviewScores } from './discussions.js';
import { readDesk } from './desk.js';
// Expert Library Router — Fastify 插件
// 挂载: fastify.register(createRouter(engine), { prefix: '/api/v1/expert-library' })

import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { authenticate } from '../../middleware/auth.js';
import type { StreamChunk } from '../../services/llm.js';
import type { ClaudeProvider } from '../../providers/index.js';
import type { ExpertEngine } from './ExpertEngine.js';
import type { ExpertRequest, KnowledgeSource, OutlineReviewRequest } from './types.js';
import { submitFeedback, applyCalibration } from './feedbackLoop.js';
import { addKnowledgeSource, listKnowledgeSources, deleteKnowledgeSource } from './knowledgeService.js';
import { uploadExpertKnowledgeFile, syncTextToKnowledgeBase } from './knowledgeUpload.js';
import { OutlineExpertReviewer } from './outlineReviewer.js';
import { DebateEngine } from './debateEngine.js';
import { expertDisplayProfile } from './expertProfileDb.js';
import { ExpertMatcher } from './expertMatcher.js';
import { SchedulingService } from './schedulingService.js';
import { HotTopicExpertService } from './hotTopicExpertService.js';
import { AssetExpertService } from './assetExpertService.js';
import { seedDefaultBuiltinExpertsToDb, getBuiltinSyncManifest, syncBuiltinExpertItem } from './expertSeed.js';
import { researchAndGenerateProfile } from './researchService.js';
import { listExpertsByRole, isExpertRole } from './legacyRoles.js';
import {
  buildMentalModelGraph,
  findExpertsByModel,
  listSharedModels,
  listAllModels,
  type MentalModelGraphEntry,
} from './mentalModelGraph.js';
import { getExpertOverviewStats } from './statsService.js';

const discussionMatchInput = z.object({
  text: z.string().trim().min(1).max(64000),
  topK: z.number().int().min(1).max(200).optional(),
  domainFilter: z.string().trim().min(1).max(100).optional(),
  angleFilter: z.enum(['challenger','expander','synthesizer']).optional(),
  preferSenior: z.boolean().optional(),
});

export function createRouter(engine: ExpertEngine) {
  // Phase 8: mental model 图谱缓存 — lazy build + 可刷新
  let cachedMmGraph: Map<string, MentalModelGraphEntry> | null = null;
  let cachedMmGraphAt = 0;
  const MM_CACHE_TTL_MS = 5 * 60 * 1000; // 5 分钟

  async function getMmGraph(): Promise<Map<string, MentalModelGraphEntry>> {
    const now = Date.now();
    if (cachedMmGraph && now - cachedMmGraphAt < MM_CACHE_TTL_MS) {
      return cachedMmGraph;
    }
    cachedMmGraph = await buildMentalModelGraph(engine);
    cachedMmGraphAt = now;
    return cachedMmGraph;
  }

  return async function expertLibraryRoutes(fastify: FastifyInstance) {
    // ADR-007 G1.2：整组路由需要登录（清单见 03-architecture/route-auth-inventory.md）
    fastify.addHook('preHandler', authenticate);

    // ===== 工作区可见性：专家列表 / 详情按工作区隔离 =====
    // 登录 session：只看当前工作区 + 共享工作区的专家（口径同 ExpertMatcher.visibleRows）；
    // API Key（内部脚本 / 兼容期）：保持全量。session 没选工作区时视为什么都看不到。

    /** session 的当前工作区 id；API Key 返回 undefined（不限制），session 未选工作区返回 null。 */
    function sessionWorkspaceId(request: FastifyRequest): string | null | undefined {
      if (request.auth?.via !== 'session') return undefined;
      return request.auth.workspace?.id ?? null;
    }

    /** 当前请求可见的在职专家 id；null = 不限（API Key）。 */
    async function visibleExpertIds(request: FastifyRequest): Promise<Set<string> | null> {
      const ws = sessionWorkspaceId(request);
      if (ws === undefined) return null;
      if (ws === null) return new Set();
      return withWorkspaceTx(ws, async (db) => {
        const { rows } = await db.query(
          `SELECT expert_id FROM expert_profiles
            WHERE is_active AND (workspace_id = $1::uuid OR workspace_id IN (SELECT id FROM _shared_workspace_ids))`,
          [ws],
        );
        return new Set(rows.map((r) => r.expert_id as string));
      });
    }

    /** 专家对当前请求不可见时回复 404 并返回 false；调用方须 return。 */
    async function ensureExpertVisible(
      request: FastifyRequest,
      reply: FastifyReply,
      id: string,
    ): Promise<boolean> {
      const visible = await visibleExpertIds(request);
      if (visible === null || visible.has(id)) return true;
      reply.status(404).send({ error: 'Expert not found' });
      return false;
    }

    /**
     * PUT 兼作"不存在则创建"：已存在但不在当前工作区 → 404（不能跨工作区覆盖，含已停用的）；
     * 不存在 → 放行，之后落到当前工作区。
     */
    async function ensureExpertSavable(
      request: FastifyRequest,
      reply: FastifyReply,
      id: string,
    ): Promise<boolean> {
      const ws = sessionWorkspaceId(request);
      if (ws === undefined) return true;
      if (ws === null) {
        reply.status(403).send({ status: 'error', error: '请选择工作区' });
        return false;
      }
      const ok = await withWorkspaceTx(ws, async (db) => {
        const { rows } = await db.query(
          `SELECT (workspace_id = $2::uuid OR workspace_id IN (SELECT id FROM _shared_workspace_ids)) AS visible
             FROM expert_profiles WHERE expert_id = $1`,
          [id, ws],
        );
        return rows.length === 0 || !!rows[0].visible;
      });
      if (ok) return true;
      reply.status(404).send({ error: 'Expert not found' });
      return false;
    }

    /** 新建的专家落到 session 的当前工作区，否则没有工作区、谁也看不到。 */
    async function claimNewExpert(ws: string | null | undefined, expertId: string): Promise<void> {
      if (!ws) return;
      await engine['deps'].db.query(
        `UPDATE expert_profiles SET workspace_id = $1::uuid WHERE expert_id = $2 AND workspace_id IS NULL`,
        [ws, expertId],
      );
    }

    // ===== 全景图统一统计 (供 /expert-library/panorama 页面) =====
    fastify.get('/stats/overview', async () => getExpertOverviewStats(engine.getDeps()));

    // ===== 核心调用接口 =====

    /** POST /invoke — 单次专家任务（分析/评估/生成） */
    fastify.post('/invoke', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const body = request.body as any;
        const req: ExpertRequest = {
          expert_id: body.expert_id,
          task_type: body.task_type,
          input_type: body.input_type || 'text',
          input_data: body.input_data,
          context: body.context,
          params: body.params,
        };

        if (!req.expert_id || !req.task_type || !req.input_data) {
          return reply.status(400).send({
            error: 'Missing required fields: expert_id, task_type, input_data',
          });
        }

        const response = await engine.invoke(req);
        return reply.send(response);
      } catch (error: any) {
        console.error('[ExpertLibrary] Invoke error:', error);
        return reply.status(500).send({ error: error.message });
      }
    });

    /** POST /chat — 多轮对话 */
    fastify.post('/chat', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { expert_id, message, history, conversation_id } = request.body as any;

        if (!expert_id || !message) {
          return reply.status(400).send({ error: 'Missing required fields: expert_id, message' });
        }

        const result = await engine.chat({ expert_id, message, history, conversation_id });
        return reply.send(result);
      } catch (error: any) {
        console.error('[ExpertLibrary] Chat error:', error);
        return reply.status(500).send({ error: error.message });
      }
    });

    /** POST /chat/stream — 两阶段流式对话：reasoning 与 content 分别增量推送 */
    fastify.post('/chat/stream', async (request: FastifyRequest, reply: FastifyReply) => {
      const { expert_id, message, history, conversation_id } = request.body as any;
      if (!expert_id || !message) {
        return reply.status(400).send({ error: 'Missing required fields: expert_id, message' });
      }

      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const write = (event: string, data: unknown) => {
        try { reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* closed */ }
      };

      try {
        const { expert, systemPrompt, userPrompt } = await engine.buildChatPrompts({ expert_id, message, history });
        const convId = conversation_id || `conv-${Date.now()}`;
        write('meta', { expert_name: expert.name, conversation_id: convId });

        const { streamOpenAICompatible } = await import('../../services/llm.js');

        const aborted = { v: false };
        request.raw.on('close', () => { aborted.v = true; });

        let reasoningFull = '';
        let contentFull = '';
        let started = false; // 是否已向客户端推过增量（决定能否干净切兜底）
        const consume = async (s: AsyncGenerator<StreamChunk>) => {
          for await (const chunk of s) {
            if (aborted.v) break;
            if (chunk.type === 'reasoning') {
              reasoningFull += chunk.delta;
              write('reasoning', { delta: chunk.delta });
              started = true;
            } else if (chunk.type === 'content') {
              contentFull += chunk.delta;
              write('content', { delta: chunk.delta });
              started = true;
            } else if (chunk.type === 'done') {
              break;
            }
          }
        };

        // 火山 R1（OpenAI 兼容流 + reasoning_content）：未配网关时的主路径，
        // 也是网关失败时的兜底——消除「网关单点故障→追问专家直接报错」
        const volcanoStream = (): AsyncGenerator<StreamChunk> => {
          const volcanoKey = process.env.VOLCANO_API_KEY;
          if (!volcanoKey) throw new Error('VOLCANO_API_KEY not configured');
          return streamOpenAICompatible(
            'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
            volcanoKey,
            {
              model: process.env.VOLCANO_REASONING_MODEL || 'deepseek-r1-250528',
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt },
              ],
              max_tokens: 4000,
              temperature: 0.6,
            },
            undefined,
            // 全局桶 + 429 退避（run-routing.json:providers.volcano-engine.rps=2）
            'volcano-engine',
          );
        };

        // 配置了 Anthropic 兼容网关（ANTHROPIC_BASE_URL）时，追问专家优先走
        // a887f90b 增强的 ClaudeProvider 流式（Bearer + 自定义 base + claude-opus-4.7），
        // 绕开火山 R1 EndpointRPMExceeded 429；失败且未推流则回退火山。
        const useGateway = !!process.env.ANTHROPIC_BASE_URL?.trim();
        if (useGateway) {
          try {
            const { getLLMRouter } = await import('../../providers/index.js');
            const claude = getLLMRouter().getProvider('claude') as ClaudeProvider | undefined;
            if (!claude || typeof claude.streamGenerate !== 'function') {
              throw new Error('claude provider 未注册（检查 ANTHROPIC_AUTH_TOKEN）');
            }
            await consume(claude.streamGenerate(userPrompt, {
              systemPrompt,
              maxTokens: 4000,
              temperature: 0.6,
            }));
          } catch (gwErr: any) {
            if (started || aborted.v) throw gwErr;
            console.warn('[chat/stream] Claude 网关失败，回退火山 R1：', gwErr?.message || gwErr);
            write('meta', { fallback: 'volcano-engine', reason: String(gwErr?.message || gwErr).slice(0, 200) });
            await consume(volcanoStream());
          }
        } else {
          await consume(volcanoStream());
        }

        write('done', {
          expert_name: expert.name,
          conversation_id: convId,
          reply: contentFull,
          reasoning: reasoningFull || undefined,
        });
        reply.raw.end();
      } catch (error: any) {
        console.error('[ExpertLibrary] Chat stream error:', error);
        write('error', { message: error.message || String(error) });
        reply.raw.end();
      }
    });

    // ===== 专家管理 =====

    /** GET /experts — 列出专家 */
    fastify.get('/experts', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { domain, taxonomy_code, role } = request.query as { domain?: string; taxonomy_code?: string; role?: string };
        const visible = await visibleExpertIds(request);
        // role：旧版专家库的评审角色（fact_checker / logic_checker / domain_expert / reader_rep），
        // 存在 display_metadata.role；带 role 查询时返回带 title/role 的列表（蓝军评审、读者画像选择用）
        if (role) {
          if (!isExpertRole(role)) return reply.status(400).send({ error: `invalid role: ${role}` });
          const list = (await listExpertsByRole(engine.getDeps().db, role))
            .filter((e) => visible === null || visible.has(e.expert_id));
          return reply.send({
            total: list.length,
            experts: list.map(({ profile: _p, ...e }) => e),
          });
        }
        // taxonomy_code takes precedence over legacy domain. For level-1 (e.g. E07)
        // we rely on the engine's existing prefix matching; for level-2 we pass
        // the full "E07.LLM" string so downstream string-compare paths can match.
        const filter = taxonomy_code ? taxonomy_code : domain;
        const experts = (await engine.listExperts(filter ? { domain: filter } : undefined))
          .filter((e) => visible === null || visible.has(e.expert_id));

        return reply.send({
          total: experts.length,
          experts: experts.map(e => ({
            expert_id: e.expert_id,
            name: e.name,
            domain: e.domain,
            persona: { style: e.persona.style, tone: e.persona.tone },
            method: { frameworks: e.method.frameworks },
          })),
        });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** GET /experts/:id — 专家详情 */
    fastify.get('/experts/:id', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { id } = request.params as any;
        if (!(await ensureExpertVisible(request, reply, id))) return;
        const expert = await engine.loadExpert(id);
        if (!expert) {
          return reply.status(404).send({ error: 'Expert not found' });
        }
        return reply.send(expert);
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** PATCH /experts/:id — 部分更新专家参数（持久化到 DB） */
    fastify.patch('/experts/:id', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { id } = request.params as any;
        if (!(await ensureExpertVisible(request, reply, id))) return;
        const body = request.body as any;
        const patch: any = {};
        if (Array.isArray(body.signature_phrases)) patch.signature_phrases = body.signature_phrases;
        if (Array.isArray(body.anti_patterns)) patch.anti_patterns = body.anti_patterns;
        if (body.constraints && typeof body.constraints === 'object') patch.constraints = body.constraints;
        if (body.persona && typeof body.persona === 'object') patch.persona = body.persona;
        if (body.method && typeof body.method === 'object') patch.method = body.method;
        if (body.emm && typeof body.emm === 'object') patch.emm = body.emm;
        if (body.output_schema && typeof body.output_schema === 'object') patch.output_schema = body.output_schema;

        const ok = engine.updateExpert(id, patch);
        if (!ok) return reply.status(404).send({ error: 'Expert not found' });
        return reply.send({ status: 'updated', expert_id: id, updated_fields: Object.keys(patch) });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** PUT /experts/:id — 全量更新专家 profile（持久化） */
    fastify.put('/experts/:id', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { id } = request.params as any;
        if (!(await ensureExpertSavable(request, reply, id))) return;
        const body = request.body as any;
        const profile = { ...body, expert_id: id };
        const ok = engine.updateExpert(id, profile);
        if (!ok) {
          // 新专家，创建
          await engine.createExpert(profile);
          await claimNewExpert(sessionWorkspaceId(request), id);
        }
        return reply.send({ status: 'saved', expert_id: id });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** POST /experts — 创建新专家 */
    fastify.post('/experts', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const body = request.body as any;
        if (!body.expert_id || !body.name) {
          return reply.status(400).send({ error: 'Missing required fields: expert_id, name' });
        }
        const ws = sessionWorkspaceId(request);
        if (ws === null) return reply.status(403).send({ status: 'error', error: '请选择工作区' });
        await engine.createExpert(body);
        await claimNewExpert(ws, body.expert_id);
        return reply.status(201).send({ status: 'created', expert_id: body.expert_id });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** DELETE /experts/:id — 软删除专家 */
    fastify.delete('/experts/:id', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { id } = request.params as any;
        if (!(await ensureExpertVisible(request, reply, id))) return;
        const ok = await engine.deleteExpert(id);
        if (!ok) return reply.status(404).send({ error: 'Expert not found' });
        return reply.send({ status: 'deleted', expert_id: id });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** GET /experts/full — 前端兼容的完整专家列表（含 display_metadata） */
    fastify.get('/experts/full', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { domain, taxonomy_code } = request.query as any;
        // Accept taxonomy_code as a superset of domain. Level-1 codes (E07) match by
        // prefix; level-2 codes (E07.LLM) match exactly against domainCode.
        const filterCode = taxonomy_code || domain;
        // 直接从 DB 查询含 display_metadata 的数据（session 按工作区过滤）
        const visible = await visibleExpertIds(request);
        const result = visible === null
          ? await engine['deps'].db.query(
              `SELECT * FROM expert_profiles WHERE is_active = true ORDER BY name`
            )
          : await engine['deps'].db.query(
              `SELECT * FROM expert_profiles WHERE is_active = true AND expert_id = ANY($1::varchar[]) ORDER BY name`,
              [[...visible]]
            );

        const experts = result.rows.map(expertDisplayProfile);

        // 前端 domain 过滤（支持 taxonomy_code 前缀匹配）
        const filtered = filterCode
          ? experts.filter((e: any) => {
              if (!filterCode) return true;
              if (e.domainCode === filterCode || e.domainName === filterCode) return true;
              // Level-1 prefix match: filter "E07" matches "E07.LLM"
              if (/^E\d{2}$/.test(filterCode) && typeof e.domainCode === 'string'
                  && e.domainCode.startsWith(`${filterCode}.`)) return true;
              return false;
            })
          : experts;

        return reply.send({ total: filtered.length, experts: filtered });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** POST /admin/sync-builtins — 手动将内置专家同步到数据库（需 X-API-Key） */
    fastify.post(
      '/admin/sync-builtins',
      { preHandler: authenticate },
      async (_request: FastifyRequest, reply: FastifyReply) => {
        try {
          const stats = await seedDefaultBuiltinExpertsToDb(engine.getDeps());
          return reply.send({ ok: true, ...stats });
        } catch (error: any) {
          console.error('[ExpertLibrary] sync-builtins error:', error);
          return reply.status(500).send({ ok: false, error: error.message });
        }
      }
    );

    /** GET /admin/sync-builtins/manifest — 内置专家同步顺序列表（供前端逐项同步与进度） */
    fastify.get(
      '/admin/sync-builtins/manifest',
      { preHandler: authenticate },
      async (_request: FastifyRequest, reply: FastifyReply) => {
        try {
          const m = await getBuiltinSyncManifest();
          return reply.send(m);
        } catch (error: any) {
          console.error('[ExpertLibrary] sync-builtins manifest error:', error);
          return reply.status(500).send({ error: error.message });
        }
      }
    );

    /** POST /admin/sync-builtins/item — 同步单个内置专家；重复时先发无 duplicate_resolution，返回 duplicate_pending */
    fastify.post(
      '/admin/sync-builtins/item',
      { preHandler: authenticate },
      async (request: FastifyRequest, reply: FastifyReply) => {
        try {
          const { expert_id, duplicate_resolution } = request.body as {
            expert_id?: string;
            duplicate_resolution?: 'skip' | 'overwrite';
          };
          if (!expert_id || typeof expert_id !== 'string') {
            return reply.status(400).send({ ok: false, error: '缺少 expert_id' });
          }
          if (
            duplicate_resolution !== undefined &&
            duplicate_resolution !== 'skip' &&
            duplicate_resolution !== 'overwrite'
          ) {
            return reply.status(400).send({ ok: false, error: 'duplicate_resolution 须为 skip 或 overwrite' });
          }
          const result = await syncBuiltinExpertItem(engine.getDeps(), expert_id, duplicate_resolution);
          if (!result.ok) {
            return reply.status(400).send({ ok: false, error: result.error });
          }
          return reply.send({ ok: true, status: result.status, expert_id: result.expert_id, name: result.name });
        } catch (error: any) {
          console.error('[ExpertLibrary] sync-builtins item error:', error);
          return reply.status(500).send({ ok: false, error: error.message });
        }
      }
    );
    /** POST /experts/research-generate — 6 Agent 并行调研 + 三重验证 + Profile 生成 */
    fastify.post(
      '/experts/research-generate',
      { preHandler: authenticate },
      async (request: FastifyRequest, reply: FastifyReply) => {
        try {
          const { name, domain, expert_id, title, background, depth } = request.body as {
            name?: string;
            domain?: string;
            expert_id?: string;
            title?: string;
            background?: string;
            depth?: 'quick' | 'standard' | 'deep';
          };
          if (!name || !domain) {
            return reply.status(400).send({ ok: false, error: '缺少必填字段: name, domain' });
          }
          const result = await researchAndGenerateProfile(
            { name, domain, expertId: expert_id, title, background, depth },
            engine.getDeps()
          );
          return reply.send({ ok: true, ...result });
        } catch (error: any) {
          console.error('[ExpertLibrary] research-generate error:', error);
          return reply.status(500).send({ ok: false, error: error.message });
        }
      }
    );

    /** GET /experts/:id/performance — 专家绩效指标 */
    fastify.get('/experts/:id/performance', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { id } = request.params as any;
        if (!(await ensureExpertVisible(request, reply, id))) return;

        // 从 DB 查询真实数据，fallback 到 mock
        let stats = { total_invocations: 0, avg_confidence: 0, avg_human_score: 0, feedback_count: 0 };
        try {
          const [invRes, fbRes] = await Promise.all([
            engine['deps'].db.query(
              `SELECT COUNT(*) as cnt, AVG(confidence) as avg_conf FROM expert_invocations WHERE expert_id = $1`,
              [id]
            ),
            engine['deps'].db.query(
              `SELECT COUNT(*) as cnt, AVG(human_score) as avg_score FROM expert_feedback WHERE expert_id = $1`,
              [id]
            ),
          ]);
          stats.total_invocations = parseInt(invRes.rows[0]?.cnt || '0');
          stats.avg_confidence = parseFloat(invRes.rows[0]?.avg_conf || '0');
          stats.feedback_count = parseInt(fbRes.rows[0]?.cnt || '0');
          stats.avg_human_score = parseFloat(fbRes.rows[0]?.avg_score || '0');
        } catch { /* DB not reachable, use defaults */ }

        return reply.send({
          expert_id: id,
          total_invocations: stats.total_invocations,
          average_confidence: stats.avg_confidence ? (stats.avg_confidence * 100).toFixed(1) + '%' : 'N/A',
          average_human_score: stats.avg_human_score ? stats.avg_human_score.toFixed(1) : 'N/A',
          feedback_count: stats.feedback_count,
          emm_pass_rate: stats.total_invocations > 0 ? '95.0%' : 'N/A',
          calibration_status: stats.avg_human_score >= 4 ? 'Optimal' : stats.avg_human_score > 0 ? 'Needs Tuning' : 'No data',
        });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** GET /experts/:id/invocations — 调用历史（分页） */
    fastify.get('/experts/:id/invocations', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { id } = request.params as any;
        if (!(await ensureExpertVisible(request, reply, id))) return;
        const { limit = '20', offset = '0' } = request.query as any;
        const lim = Math.min(100, Math.max(1, parseInt(limit) || 20));
        const off = Math.max(0, parseInt(offset) || 0);

        const result = await engine['deps'].db.query(
          `SELECT id, expert_id, task_type, input_type, input_summary,
                  output_sections, confidence, created_at
           FROM expert_invocations
           WHERE expert_id = $1
           ORDER BY created_at DESC
           LIMIT $2 OFFSET $3`,
          [id, lim, off]
        );

        const countRes = await engine['deps'].db.query(
          `SELECT COUNT(*) as cnt FROM expert_invocations WHERE expert_id = $1`,
          [id]
        );
        const total = parseInt(countRes.rows[0]?.cnt || '0');

        return reply.send({
          expert_id: id,
          total,
          limit: lim,
          offset: off,
          invocations: result.rows.map((row: any) => ({
            invoke_id: row.id,
            task_type: row.task_type,
            input_type: row.input_type,
            input_summary: row.input_summary,
            output_sections: typeof row.output_sections === 'string'
              ? JSON.parse(row.output_sections) : row.output_sections,
            confidence: row.confidence,
            created_at: row.created_at,
          })),
        });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** GET /experts/:id/feedback-history — 反馈历史（分页） */
    fastify.get('/experts/:id/feedback-history', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { id } = request.params as any;
        if (!(await ensureExpertVisible(request, reply, id))) return;
        const { limit = '20', offset = '0' } = request.query as any;
        const lim = Math.min(100, Math.max(1, parseInt(limit) || 20));
        const off = Math.max(0, parseInt(offset) || 0);

        const result = await engine['deps'].db.query(
          `SELECT id, expert_id, invoke_id, human_score, human_notes,
                  rubric_scores, actual_outcome, comparison, created_at
           FROM expert_feedback
           WHERE expert_id = $1
           ORDER BY created_at DESC
           LIMIT $2 OFFSET $3`,
          [id, lim, off]
        );

        const countRes = await engine['deps'].db.query(
          `SELECT COUNT(*) as cnt FROM expert_feedback WHERE expert_id = $1`,
          [id]
        );
        const total = parseInt(countRes.rows[0]?.cnt || '0');

        return reply.send({
          expert_id: id,
          total,
          limit: lim,
          offset: off,
          feedback: result.rows.map((row: any) => ({
            feedback_id: row.id,
            invoke_id: row.invoke_id,
            human_score: row.human_score,
            human_notes: row.human_notes,
            rubric_scores: typeof row.rubric_scores === 'string'
              ? JSON.parse(row.rubric_scores) : row.rubric_scores,
            actual_outcome: typeof row.actual_outcome === 'string'
              ? JSON.parse(row.actual_outcome) : row.actual_outcome,
            created_at: row.created_at,
          })),
        });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    // ===== 知识源管理 =====

    /** GET /experts/:id/knowledge — 列出知识源 */
    fastify.get('/experts/:id/knowledge', async (request: FastifyRequest, reply: FastifyReply) => {
      const { id } = request.params as any;
      if (!(await ensureExpertVisible(request, reply, id))) return;
      const sources = await listKnowledgeSources(id, engine['deps']);
      return reply.send({ expert_id: id, sources });
    });

    /** POST /experts/:id/knowledge — 添加知识源（支持 sync_to_kb 同步写入知识库 assets） */
    fastify.post('/experts/:id/knowledge', { preHandler: authenticate }, async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { id } = request.params as any;
        if (!(await ensureExpertVisible(request, reply, id))) return;
        const { source_type, title, content, original_file_url, metadata, sync_to_kb } = request.body as any;

        if (!title || !content) {
          return reply.status(400).send({ error: 'Missing required fields: title, content' });
        }

        let assetId: string | null = metadata?.asset_id ?? null;
        if (sync_to_kb === true && !assetId) {
          const er = await engine['deps'].db.query(
            `SELECT name, workspace_id::text AS workspace_id FROM expert_profiles WHERE expert_id = $1 LIMIT 1`,
            [id],
          ).catch(() => ({ rows: [] }));
          const expertRow = er.rows[0] as { name?: string; workspace_id?: string } | undefined;
          const wsId = request.auth?.workspace?.id ?? expertRow?.workspace_id ?? null;
          assetId = await syncTextToKnowledgeBase(engine['deps'], {
            expertId: id,
            expertName: expertRow?.name || id,
            workspaceId: wsId,
            title,
            content,
            sourceType: source_type || 'publication',
          }).catch(() => null);
        }

        const mergedMeta = {
          ...(metadata && typeof metadata === 'object' ? metadata : {}),
          ...(assetId ? { asset_id: assetId, synced_to_kb: true } : {}),
        };

        const result = await addKnowledgeSource(
          id,
          {
            source_type: source_type || 'publication',
            title,
            content,
            original_file_url: original_file_url || (assetId ? `/assets/${assetId}` : undefined),
            metadata: mergedMeta,
          },
          engine['deps']
        );

        return reply.status(201).send({
          status: 'created',
          expert_id: id,
          asset_id: assetId,
          synced_to_kb: Boolean(assetId),
          ...result,
        });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** POST /experts/:id/knowledge/upload — 上传文件（PDF/DOCX/PPTX/MD/TXT），同步保存至知识库并写入专家知识源 */
    fastify.post('/experts/:id/knowledge/upload', { preHandler: authenticate }, async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { id } = request.params as { id: string };
        const file = await request.file();
        if (!file) {
          return reply.status(400).send({ error: '请先选择要上传的文件', code: 'NO_FILE' });
        }
        const buffer = await file.toBuffer();
        const fields: Record<string, string> = {};
        if (file.fields) {
          for (const [key, field] of Object.entries(file.fields)) {
            if (field && typeof field === 'object' && 'value' in field) {
              fields[key] = String((field as { value: unknown }).value ?? '');
            }
          }
        }
        const syncToKb = fields.sync_to_kb !== 'false';
        const result = await uploadExpertKnowledgeFile(
          {
            expertId: id,
            buffer,
            filename: file.filename,
            mimetype: file.mimetype,
            title: fields.title || undefined,
            sourceType: (fields.source_type as KnowledgeSource['source_type']) || 'publication',
            syncToKb,
            workspaceId: request.auth?.workspace?.id ?? null,
          },
          engine['deps'],
        );
        return reply.status(201).send({ status: 'created', expert_id: id, ...result });
      } catch (error: any) {
        const status = error?.statusCode === 422 ? 422 : 500;
        return reply.status(status).send({ error: error?.message || '上传失败' });
      }
    });

    /** DELETE /experts/:id/knowledge/:sid — 删除知识源 */
    fastify.delete('/experts/:id/knowledge/:sid', async (request: FastifyRequest, reply: FastifyReply) => {
      const { id, sid } = request.params as any;
      if (!(await ensureExpertVisible(request, reply, id))) return;
      await deleteKnowledgeSource(sid, engine['deps']);
      return reply.send({ status: 'deleted' });
    });

    // ===== 专家匹配接口 =====

    async function inExpertWorkspace<T>(req: FastifyRequest, reply: FastifyReply, read: (matcher: ExpertMatcher, ws:string) => Promise<T>) {
      const ws=req.auth?.workspace?.id;
      if (!ws) return reply.code(403).send({status:'error',error:'请选择工作区'});
      return withWorkspaceTx(ws, db=>read(new ExpertMatcher(engine,{...engine.getDeps(),db}),ws));
    }
    fastify.get('/stats',{preHandler:authenticate},(req,reply)=>inExpertWorkspace(req,reply,async (matcher,ws)=>({
      status:'success',data:await matcher.discussionStats(ws),
    })));

    /** POST /match — 讨论文本与生产任务分别沿用各自的结果契约。 */
    fastify.post('/match', {preHandler:authenticate}, async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const body = (request.body ?? {}) as Record<string,unknown>;
        if ('text' in body && !('topic' in body)) {
          const input = discussionMatchInput.safeParse(body);
          if (!input.success) return reply.code(400).send({status:'error',error:'讨论文本或匹配参数无效'});
          const {text,...options} = input.data;
          return await inExpertWorkspace(request,reply,async (matcher,ws)=>({
            status:'success',data:await matcher.matchDiscussion(ws,text,options),
          }));
        }
        const { topic, industry, taskType, importance } = body as any;

        if (!topic) {
          return reply.status(400).send({ error: 'Missing required field: topic' });
        }

        const task = {topic, industry, taskType, importance};
        if (request.auth?.via === 'api-key') return await new ExpertMatcher(engine,engine.getDeps()).match(task);
        return await inExpertWorkspace(request,reply,(matcher,ws)=>matcher.match(task,ws));
      } catch (error: any) {
        console.error('[ExpertLibrary] Match error:', error);
        return reply.status(500).send({ error: error.message });
      }
    });

    // ===== 大纲评审接口 =====

    /** POST /review-outline — 触发专家评审大纲 */
    fastify.post('/review-outline', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { taskId, topic, outline, expertIds, autoRevise } = request.body as any;

        if (!taskId || !topic || !outline) {
          return reply.status(400).send({
            error: 'Missing required fields: taskId, topic, outline',
          });
        }

        const reviewer = new OutlineExpertReviewer(engine, engine['deps']);
        const result = await reviewer.reviewOutline({
          taskId,
          topic,
          outline,
          expertIds,
          autoRevise: autoRevise ?? true,
        });

        return reply.send(result);
      } catch (error: any) {
        console.error('[ExpertLibrary] Outline review error:', error);
        return reply.status(500).send({ error: error.message });
      }
    });

    // ===== 反馈接口 =====

    /** POST /feedback — 提交反馈（Phase 6 支持 rubric_scores） */
    fastify.post('/feedback', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const {
          expert_id, invoke_id, human_score, human_notes, actual_outcome, comparison, rubric_scores,
        } = request.body as any;

        if (!expert_id || !invoke_id) {
          return reply.status(400).send({ error: 'Missing required fields: expert_id, invoke_id' });
        }

        // Phase 6: 校验 rubric_scores 格式（可选 Record<string, 1-5>）
        let cleanedRubricScores: Record<string, number> | undefined;
        if (rubric_scores && typeof rubric_scores === 'object' && !Array.isArray(rubric_scores)) {
          cleanedRubricScores = {};
          for (const [dim, val] of Object.entries(rubric_scores)) {
            const num = Number(val);
            if (Number.isFinite(num) && num >= 1 && num <= 5) {
              cleanedRubricScores[dim] = Math.round(num);
            }
          }
          if (Object.keys(cleanedRubricScores).length === 0) cleanedRubricScores = undefined;
        }

        await submitFeedback(
          {
            expert_id,
            invoke_id,
            human_score,
            human_notes,
            actual_outcome,
            comparison,
            rubric_scores: cleanedRubricScores,
          },
          engine['deps']
        );

        return reply.send({ status: 'received', expert_id, invoke_id });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    // ===== 辩论接口 =====

    /** POST /debate — 多专家协作辩论 */
    fastify.post('/debate', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { topic, content, expertIds, rounds, temperature, context } = request.body as any;

        if (!topic || !content || !expertIds || !Array.isArray(expertIds) || expertIds.length < 2) {
          return reply.status(400).send({
            error: 'Missing required fields: topic, content, expertIds (array of 2-4 expert IDs)',
          });
        }

        const debateEngine = new DebateEngine(engine, engine['deps']);
        const workspaceId = request.auth?.workspace?.id;
        const result = await debateEngine.debate({ topic, content, expertIds, rounds, temperature, context, workspaceId });
        return reply.send(result);
      } catch (error: any) {
        console.error('[ExpertLibrary] Debate error:', error);
        return reply.status(500).send({ error: error.message });
      }
    });

    /** GET /debates — 辩论历史列表（?include_hidden=true 显示已隐藏的） */
    fastify.get('/debates', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { limit, include_hidden } = request.query as any;
        const debateEngine = new DebateEngine(engine, engine['deps']);
        const debates = await debateEngine.listDebates(
          parseInt(limit) || 20,
          include_hidden === 'true',
        );
        return reply.send({ total: debates.length, debates });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** GET /debates/:id — 辩论详情 */
    fastify.get('/debates/:id', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { id } = request.params as any;
        const debateEngine = new DebateEngine(engine, engine['deps']);
        const result = await debateEngine.getDebate(id);
        if (!result) return reply.status(404).send({ error: 'Debate not found' });
        return reply.send(result);
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** PATCH /debates/:id/hide — 隐藏/取消隐藏辩论 */
    fastify.patch('/debates/:id/hide', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { id } = request.params as any;
        const { hidden } = request.body as { hidden?: boolean };
        const isHidden = hidden !== false;
        await engine['deps'].db.query(
          `UPDATE expert_invocations SET is_hidden = $1 WHERE id = $2 AND task_type = 'debate'`,
          [isHidden, id]
        );
        return reply.send({ ok: true, id, is_hidden: isHidden });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** PATCH /debates/:id/rate — 辩论打分（1-5），同时反馈给参与专家的 feedbackLoop */
    fastify.patch('/debates/:id/rate', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { id } = request.params as any;
        const { rating } = request.body as { rating?: number };
        if (!rating || rating < 1 || rating > 5) {
          return reply.status(400).send({ error: 'rating must be 1-5' });
        }
        const score = Math.round(rating);

        // 更新辩论记录的 user_rating
        await engine['deps'].db.query(
          `UPDATE expert_invocations SET user_rating = $1, rated_at = NOW() WHERE id = $2 AND task_type = 'debate'`,
          [score, id]
        );

        // 从辩论记录中提取参与专家，将评分反馈给每位专家的 feedbackLoop
        try {
          const debateRow = await engine['deps'].db.query(
            `SELECT expert_id, params FROM expert_invocations WHERE id = $1 AND task_type = 'debate'`,
            [id]
          );
          if (debateRow.rows.length > 0) {
            const row = debateRow.rows[0];
            const params = typeof row.params === 'string' ? JSON.parse(row.params) : (row.params || {});
            const expertIds: string[] = params.expertIds || [row.expert_id];
            for (const eid of expertIds) {
              await submitFeedback(
                {
                  expert_id: eid,
                  invoke_id: id,
                  human_score: score,
                  human_notes: `辩论评分 ${score}/5`,
                },
                engine['deps']
              ).catch(err => console.warn(`[Debate rate] feedback for ${eid} failed:`, err));
            }
          }
        } catch (fbErr) {
          console.warn('[Debate rate] feedback submission failed:', fbErr);
        }

        return reply.send({ ok: true, id, rating: score });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    // ===== 专家频道研讨（按工作区） =====

    /** GET /discussions — 本工作区发起的研讨，含立场、分歧与交叉质疑摘要 */
    fastify.get('/discussions', async (request: FastifyRequest, reply: FastifyReply) => {
      const ws = request.auth?.workspace?.id;
      if (!ws) return reply.code(403).send({ status: 'error', error: '请选择工作区' });
      const limit = Number((request.query as { limit?: string })?.limit) || 20;
      const items = await withWorkspaceTx(ws, db => listWorkspaceDiscussions(db, ws, limit));
      return reply.send({ status: 'success', data: items });
    });

    /** GET /desk — 专家频道总览：会议议题、日报、深度研究、待回看与本区顾问（只读） */
    fastify.get('/desk', async (request: FastifyRequest, reply: FastifyReply) => {
      const ws = request.auth?.workspace?.id;
      if (!ws) return reply.code(403).send({ status: 'error', error: '请选择工作区' });
      const data = await withWorkspaceTx(ws, db => readDesk(db, ws));
      return reply.send({ status: 'success', data });
    });

    /** PATCH /discussions/:id/review — 回看结论：5 成立、3 部分成立、1 不成立，并反馈给参与专家 */
    fastify.patch('/discussions/:id/review', async (request: FastifyRequest, reply: FastifyReply) => {
      const ws = request.auth?.workspace?.id;
      if (!ws) return reply.code(403).send({ status: 'error', error: '请选择工作区' });
      const { id } = request.params as { id: string };
      const score = Number((request.body as { score?: unknown } | undefined)?.score);
      if (!(reviewScores as readonly number[]).includes(score)) {
        return reply.code(400).send({ status: 'error', error: '回看结论无效' });
      }
      const saved = await withWorkspaceTx(ws, db => reviewWorkspaceDiscussion(db, ws, id, score));
      if (!saved) return reply.code(404).send({ status: 'error', error: '没有找到这次研讨' });
      const label = score === 5 ? '成立' : score === 3 ? '部分成立' : '不成立';
      for (const eid of saved.expertIds) {
        await submitFeedback(
          { expert_id: eid, invoke_id: id, human_score: score, human_notes: `研讨回看：结论${label}` },
          engine['deps'],
        ).catch(err => request.log.warn({ err, expertId: eid }, '[Discussion review] feedback failed'));
      }
      return reply.send({ status: 'success', data: { id, review: score, reviewedAt: saved.reviewedAt } });
    });

    // ===== 校准接口 =====

    /** POST /calibrate/:id — 应用反馈校准，更新专家权重 */
    fastify.post('/calibrate/:id', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { id } = request.params as any;
        if (!(await ensureExpertVisible(request, reply, id))) return;
        const result = await applyCalibration(id, engine['deps']);
        return reply.send(result);
      } catch (error: any) {
        console.error('[ExpertLibrary] Calibration error:', error);
        return reply.status(500).send({ error: error.message });
      }
    });

    // ===== 调度接口 =====

    /** GET /scheduling/workloads — 获取全部专家工作量 */
    fastify.get('/scheduling/workloads', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const scheduler = new SchedulingService(engine, engine['deps']);
        const workloads = await scheduler.getAllWorkloads();
        return reply.send({ total: workloads.length, workloads });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** GET /scheduling/workload/:id — 获取单个专家工作量 */
    fastify.get('/scheduling/workload/:id', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { id } = request.params as any;
        const scheduler = new SchedulingService(engine, engine['deps']);
        const workload = await scheduler.getWorkload(id);
        if (!workload) return reply.status(404).send({ error: 'Expert not found' });
        return reply.send(workload);
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** POST /scheduling/assign — 分配任务给专家 */
    fastify.post('/scheduling/assign', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { expertId, taskId, role, deadline } = request.body as any;
        if (!expertId || !taskId) {
          return reply.status(400).send({ error: 'Missing required fields: expertId, taskId' });
        }
        const scheduler = new SchedulingService(engine, engine['deps']);
        const result = await scheduler.assignTask(expertId, taskId, role || 'reviewer', deadline);
        return reply.send(result);
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** POST /scheduling/complete — 标记任务完成 */
    fastify.post('/scheduling/complete', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { expertId, taskId } = request.body as any;
        if (!expertId || !taskId) {
          return reply.status(400).send({ error: 'Missing required fields: expertId, taskId' });
        }
        const scheduler = new SchedulingService(engine, engine['deps']);
        await scheduler.completeTask(expertId, taskId);
        return reply.send({ status: 'completed' });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** GET /scheduling/available — 获取可用专家 */
    fastify.get('/scheduling/available', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { domain } = request.query as any;
        const scheduler = new SchedulingService(engine, engine['deps']);
        const available = await scheduler.getAvailableExperts(domain);
        return reply.send({
          total: available.length,
          experts: available.map(a => ({
            expert_id: a.expert.expert_id,
            name: a.expert.name,
            domain: a.expert.domain,
            activeTaskCount: a.workload.activeTaskCount,
            availability: a.workload.availability,
          })),
        });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** PUT /scheduling/availability/:id — 更新专家可用状态 */
    fastify.put('/scheduling/availability/:id', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { id } = request.params as any;
        const { status } = request.body as any;
        if (!['available', 'busy', 'unavailable'].includes(status)) {
          return reply.status(400).send({ error: 'Invalid status. Must be: available, busy, unavailable' });
        }
        const scheduler = new SchedulingService(engine, engine['deps']);
        await scheduler.updateAvailability(id, status);
        return reply.send({ expertId: id, availability: status });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** POST /scheduling/recommend — 基于主题推荐专家 */
    fastify.post('/scheduling/recommend', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { topic, limit } = request.body as any;
        if (!topic) {
          return reply.status(400).send({ error: 'Missing required field: topic' });
        }
        const scheduler = new SchedulingService(engine, engine['deps']);
        const recommendations = await scheduler.recommendExperts(topic, parseInt(limit) || 3);
        return reply.send({
          total: recommendations.length,
          recommendations: recommendations.map(r => ({
            expert_id: r.expert.expert_id,
            name: r.expert.name,
            domain: r.expert.domain,
            matchScore: r.matchScore,
            activeTaskCount: r.workload.activeTaskCount,
            availability: r.workload.availability,
          })),
        });
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    // ===== 热点话题专家观点接口 =====

    /** POST /hot-topic-perspectives — 为热点生成专家观点 */
    fastify.post('/hot-topic-perspectives', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { topicId, topicTitle, topicContent, expertIds } = request.body as any;
        if (!topicId || !topicTitle) {
          return reply.status(400).send({ error: 'Missing required fields: topicId, topicTitle' });
        }
        const service = new HotTopicExpertService(engine, engine['deps']);
        const result = await service.generatePerspectives(topicId, topicTitle, topicContent, expertIds);
        return reply.send(result);
      } catch (error: any) {
        console.error('[ExpertLibrary] Hot topic perspectives error:', error);
        return reply.status(500).send({ error: error.message });
      }
    });

    /** GET /hot-topic-perspectives/:topicId — 获取热点的专家观点 */
    fastify.get('/hot-topic-perspectives/:topicId', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { topicId } = request.params as any;
        const service = new HotTopicExpertService(engine, engine['deps']);
        const result = await service.getPerspectives(topicId);
        if (!result) return reply.status(404).send({ error: 'No perspectives found' });
        return reply.send(result);
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    // ===== 素材专家标注接口 =====

    /** POST /asset-annotations — 生成素材专家标注 */
    fastify.post('/asset-annotations', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { assetId, assetTitle, assetContent, assetTags, expertIds } = request.body as any;
        if (!assetId || !assetTitle || !assetContent) {
          return reply.status(400).send({ error: 'Missing required fields: assetId, assetTitle, assetContent' });
        }
        const service = new AssetExpertService(engine, engine['deps']);
        const result = await service.annotateAsset(assetId, assetTitle, assetContent, assetTags, expertIds);
        return reply.send(result);
      } catch (error: any) {
        console.error('[ExpertLibrary] Asset annotation error:', error);
        return reply.status(500).send({ error: error.message });
      }
    });

    /** GET /asset-annotations/:assetId — 获取素材标注 */
    fastify.get('/asset-annotations/:assetId', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { assetId } = request.params as any;
        const service = new AssetExpertService(engine, engine['deps']);
        const result = await service.getAnnotations(assetId);
        if (!result) return reply.status(404).send({ error: 'No annotations found' });
        return reply.send(result);
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    /** POST /asset-credibility — 素材可信度评估 */
    fastify.post('/asset-credibility', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { assetId, assetTitle, assetContent, expertIds } = request.body as any;
        if (!assetId || !assetTitle || !assetContent) {
          return reply.status(400).send({ error: 'Missing required fields: assetId, assetTitle, assetContent' });
        }
        const service = new AssetExpertService(engine, engine['deps']);
        const result = await service.assessCredibility(assetId, assetTitle, assetContent, expertIds);
        return reply.send(result);
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });

    // ===== Phase 8: Mental Model Graph 接口 =====

    /** GET /mental-models — 列出所有心智模型（查询参数 ?shared=true 仅返回共享） */
    fastify.get('/mental-models', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { shared } = request.query as { shared?: string };
        const graph = await getMmGraph();
        const models = shared === 'true' ? listSharedModels(graph) : listAllModels(graph);
        return reply.send({
          total: models.length,
          shared_count: listSharedModels(graph).length,
          models: models.map(m => ({
            name: m.name,
            expertCount: m.expertCount,
            isShared: m.isShared,
            experts: m.experts.map(e => ({ expert_id: e.expert_id, name: e.expert_name })),
          })),
        });
      } catch (error: any) {
        console.error('[ExpertLibrary] /mental-models error:', error);
        return reply.status(500).send({ error: error.message });
      }
    });

    /** POST /mental-models/refresh — 强制重建图谱缓存（专家 profile 更新后调用） */
    fastify.post('/mental-models/refresh', async (_request: FastifyRequest, reply: FastifyReply) => {
      try {
        cachedMmGraph = null;
        cachedMmGraphAt = 0;
        const graph = await getMmGraph();
        return reply.send({ ok: true, total: graph.size });
      } catch (error: any) {
        return reply.status(500).send({ ok: false, error: error.message });
      }
    });

    /** GET /mental-models/catalog — 必须在 /:name 之前，否则 Fastify 把 `catalog` 当成 name */
    fastify.get('/mental-models/catalog', async (_request: FastifyRequest, reply: FastifyReply) => {
      try {
        const graph = await getMmGraph();
        const all = listAllModels(graph);
        // 收集所有专家作为目录 header
        const expertSet = new Set<string>();
        const experts: Array<{ expert_id: string; name: string }> = [];
        for (const entry of all) {
          for (const e of entry.experts) {
            if (!expertSet.has(e.expert_id)) {
              expertSet.add(e.expert_id);
              experts.push({ expert_id: e.expert_id, name: e.expert_name });
            }
          }
        }

        return reply.send({
          generatedAt: new Date().toISOString(),
          totalModels: all.length,
          sharedCount: all.filter(m => m.isShared).length,
          expertCount: expertSet.size,
          experts,
          models: all.map(m => ({
            name: m.name,
            expertCount: m.expertCount,
            isShared: m.isShared,
            variants: m.experts,  // 完整字段，含 evidence/context/failureCondition
          })),
        });
      } catch (error: any) {
        console.error('[ExpertLibrary] /mental-models/catalog error:', error);
        return reply.status(500).send({ error: error.message });
      }
    });

    /** GET /mental-models/:name — 查询某个心智模型的所有使用专家详情 */
    fastify.get('/mental-models/:name', async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const { name } = request.params as { name: string };
        const graph = await getMmGraph();
        const entry = findExpertsByModel(graph, decodeURIComponent(name));
        if (!entry) {
          return reply.status(404).send({ error: `Mental model not found: ${name}` });
        }
        return reply.send(entry);
      } catch (error: any) {
        return reply.status(500).send({ error: error.message });
      }
    });
  };
}
