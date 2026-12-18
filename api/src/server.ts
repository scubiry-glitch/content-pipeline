// 内容生产流水线 API Server (MVP)
// 技术栈: Fastify + TypeScript + PostgreSQL + BullMQ

// 首先加载环境变量，确保在所有模块导入前完成
import { withBootLockTimeout } from './db/bootDdl.js';
import { checkStartupConfig, logStartupConfig } from './config/startupCheck.js';
import { resolveWorkerDiagnosticsPort } from './config/workerDiagnosticsPort.js';
import { roleFromEnv, startJobs, type JobContext } from './jobs/registry.js';
import { modelSlotSettings } from './config/modelSlots.js';
import { registerAccountSlots } from './kernel/operations/accountSlots.js';
import { withWorkspaceTx } from './kernel/workspace/index.js';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';

// 仅用 cwd 解析 .env，使 `tsc` 产出的 CommonJS 可被 `node dist/server.js` / PM2 正常运行
const envPaths = [
  path.join(process.cwd(), '.env'),
  path.join(process.cwd(), 'api', '.env'),
  path.resolve(process.cwd(), '..', '.env'),
  path.resolve(process.cwd(), '..', 'api', '.env'),
];

let envLoaded = false;
for (const envPath of envPaths) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
    console.log('[Server] Loaded environment from:', envPath);
    envLoaded = true;
    break;
  }
}

if (!envLoaded) {
  console.warn('[Server] Warning: .env file not found, using environment variables');
  dotenv.config(); // 尝试默认路径
}

import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import cookie from '@fastify/cookie';
import { authRoutes } from './routes/auth.js';
import { workspaceRoutes } from './routes/workspaces.js';
import { adminUserRoutes } from './routes/admin/users.js';
import { adminAuditRoutes } from './routes/admin/audit.js';
import { productionRoutes } from './routes/production.js';
import { researchRoutes as researchProductRoutes } from './modules/research-products/routes.js';
import { assetRoutes } from './routes/assets.js';
import { outputRoutes } from './routes/outputs.js';
import { rssRoutes } from './routes/rss.js';
import { meetingNotesRoutes } from './routes/meetingNotes.js';
import { recommendationRoutes } from './routes/recommendation.js';
import { archiveRoutes } from './routes/archive.js';
import { researchRoutes } from './routes/research.js';
import { reportRoutes } from './routes/reports.js';
import { v34ReportRoutes } from './routes/v34-reports.js';
import { v34HotTopicRoutes } from './routes/v34-hot-topics.js';
import { v34AssetRoutes } from './routes/v34-assets.js';
import { v40ComplianceRoutes } from './routes/v40-compliance.js';
import { v41OrchestratorRoutes } from './routes/v41-orchestrator.js';
import { v42Stage3Routes } from './routes/v42-stage3.js';
import communityTopicRoutes from './routes/communityTopics.js';
import streamingOutlineRoutes from './routes/streamingOutline.js';
import { streamingBlueTeamRoutes } from './routes/streamingBlueTeam.js';
import { streamingSequentialRoutes } from './routes/streamingSequential.js';
import { createExpertEngine, createRouter as createExpertLibraryRouter } from './modules/expert-library/index.js';
import { createPipelineDeps } from './modules/expert-library/adapters/pipeline.js';
import { initExpertEngineSingleton } from './modules/expert-library/singleton.js';
import { createContentLibraryEngine, createRouter as createContentLibraryRouter, momentRoutes } from './modules/content-library/index.js';
import { knowledgeViewRoutes } from './modules/content-library/routes/views.js';
import { ingestRoutes } from './modules/content-library/routes/ingest.js';
import { createContentLibraryPipelineDeps } from './modules/content-library/adapters/pipeline.js';
import { initContentLibraryEngineSingleton } from './modules/content-library/singleton.js';
import {
  createMeetingNotesEngine,
  createLocalAssetsAiAdapter,
  createRouter as createMeetingNotesRouter,
} from './modules/meeting-notes/index.js';
import { MEETING_NOTES_EVENTS } from './modules/meeting-notes/types.js';
import {
  createPipelineDeps as createMeetingNotesDeps,
  createMeetingNotesEventBus,
  createPipelineDBAdapter as createMeetingNotesDBAdapter,
  createPipelineExpertsAdapter,
  createPipelineExpertApplicationAdapter,
  createSemanticEmbeddingAdapter,
} from './modules/meeting-notes/adapters/pipeline.js';
import { initMeetingNotesEngineSingleton } from './modules/meeting-notes/singleton.js';
import { RunQueue } from './modules/meeting-notes/runs/runQueue.js';
import {
  createCeoEngine,
  createRouter as createCeoRouter,
  createCeoPipelineDeps,
  initCeoEngineSingleton,
} from './modules/ceo/index.js';
import { createServiceLLMCeoAdapter, createClaudeCliCeoLLMAdapterV2 } from './modules/ceo/adapters/llm.js';
import { resolveStrategyForMeeting, shouldSkipExpertAnalysis } from './services/expert-application/meetingKindStrategyMap.js';
import { query } from './db/connection.js';
import { registerAccountRoutes } from './kernel/account/profile.js';
import { registerWorkspaceAccessRoutes } from './kernel/workspace/index.js';
import {
  generateEmbedding,
  hasAvailableLLM,
  getAvailableLLMs,
  generateWithClaude,
  generateWithKimi,
  generateWithOpenAI,
} from './services/llm.js';
import { sentimentRoutes } from './routes/sentiment.js';
import { favoritesRoutes } from './routes/favorites.js';
import { publicAPIRoutes } from './routes/public-api.js';
import { llmRoutes } from './routes/llm.js';

import { aiProcessingRoutes } from './routes/ai-processing.js';
import { assetsAIProcessingRoutes } from './routes/assets-ai-processing.js';
import { taxonomyRoutes } from './routes/taxonomy.js';
import { ensureTaxonomySchema, sync as taxonomySync } from './services/taxonomyService.js';
import { setupAuth } from './middleware/auth.js';
import { buildCorsOptions } from './middleware/corsConfig.js';
import { v1Routes } from './routes/v1/index.js';
// RSS 自动采集已整合到 rssCollector.ts，不再使用 rssCrawler.js
import { errorHandler } from './middleware/errorHandler.js';
import { getDirectoryWatcherService } from './services/directoryWatcher.js';
import { initLLMRouter, isClaudeCodeEnvironment } from './providers/index.js';
import { databaseBootMode, isHttpReplica } from './config/databaseBoot.js';
import { createPool, ensureDbPoolConnected, ensureRuntimePerformanceIndexes, initDatabase, setupAuthSchema } from './db/connection.js';
import { ensureCeoModuleSchema } from './db/ensureCeoSchema.js';
import { ensureKnowledgeSchema } from './db/ensureKnowledgeSchema.js';
import { ensureMeetingNotesModuleSchema } from './db/ensureMeetingNotesSchema.js';
import { printAPICheckReport, validateRequiredConfig } from './services/apiCheck.js';

async function main() {
  // 关键配置缺失直接退出（ADR-007 G4.1）；放在任何连库/起任务之前
  logStartupConfig(checkStartupConfig());
  // 打印 API 配置检查报告
  printAPICheckReport();

  // 验证必需的配置
  validateRequiredConfig();

  // Initialize LLM Router
  const claudeApiKey =
    process.env.CLAUDE_API_KEY ||
    process.env.ANTHROPIC_API_KEY ||
    process.env.ANTHROPIC_AUTH_TOKEN?.trim();
  const openaiApiKey = process.env.OPENAI_API_KEY;
  const inClaudeCode = isClaudeCodeEnvironment();

  const kimiApiKey = process.env.KIMI_API_KEY || (claudeApiKey?.startsWith('sk-kimi') ? claudeApiKey : undefined);

  // 初始化 LLM Router（如果没有配置 API Key 会抛出错误）
  initLLMRouter({
    kimiApiKey,
    claudeApiKey: claudeApiKey?.startsWith('sk-kimi') ? undefined : claudeApiKey,
    openaiApiKey,
    useClaudeCode: inClaudeCode && !claudeApiKey,
  });
  console.log('✓ LLM Router initialized');

  let resolveDbReady!: () => void;
  const dbReadyPromise = new Promise<void>((resolve) => {
    resolveDbReady = resolve;
  });

  const fastify = Fastify({
    logger: {
      level: 'info'
    }
  });

  const closeHandlers: Array<() => Promise<void> | void> = [];
  fastify.addHook('onClose', async () => { for (const stop of closeHandlers) await stop(); });

  // Register plugins (CORS 支持 CORS_ALLOWED_ORIGINS 白名单配置 — ADR-006 P1.7)
  await fastify.register(cors, buildCorsOptions());

  await fastify.register(multipart, {
    limits: {
      fileSize: 50 * 1024 * 1024 // 50MB
    }
  });

  await fastify.register(cookie, {
    secret: process.env.COOKIE_SECRET || process.env.ADMIN_API_KEY || 'dev-cookie-secret-change-in-production',
    parseOptions: {},
  });

  // Setup authentication
  setupAuth(fastify);

  // 认证与 workspace 路由（公开 + 受保护混合，由各路由内部 preHandler 控制）
  await fastify.register(authRoutes, { prefix: '/api/auth' });
  // ADR-006 P1.7: /api/v1 稳定契约路由（会议列表/详情、L3 账本、CEO 房间摘要）
  await fastify.register(v1Routes, { prefix: '/api/v1' });
  await fastify.register(workspaceRoutes, { prefix: '/api/workspaces' });
  await fastify.register(adminUserRoutes, { prefix: '/api/admin/users' });
  await fastify.register(adminAuditRoutes, { prefix: '/api/admin/audit' });

  fastify.addHook('onRequest', async (request, _reply) => {
    const url = request.raw.url || '';
    if (url === '/health' || url.startsWith('/health?')) return;
    await dbReadyPromise;
  });

  // Health check (public)
  fastify.get('/health', async () => {
    return {
      status: 'ok',
      service: 'content-pipeline-api',
      version: '3.0.0',
      timestamp: new Date().toISOString()
    };
  });

  // API routes (v1)
  await fastify.register(productionRoutes, { prefix: '/api/v1/production' });
  await fastify.register(researchProductRoutes, { prefix: '/api/v1/research-products' });
  await fastify.register(assetRoutes, { prefix: '/api/v1/assets' });
  await fastify.register(outputRoutes, { prefix: '/api/v1/outputs' });
  // 同一父级下挂载 RSS + 会议纪要：避免对同一 prefix 连续 register 时子插件封装导致部分路由未挂到根实例（本地曾出现 meeting-note-sources 404）。
  await fastify.register(
    async function qualityRoutesBundle(instance: FastifyInstance) {
      await instance.register(rssRoutes);
      await instance.register(meetingNotesRoutes);
    },
    { prefix: '/api/v1/quality' },
  );
  await fastify.register(recommendationRoutes, { prefix: '/api/v1/recommendations' });
  await fastify.register(archiveRoutes, { prefix: '/api/v1/archive' });
  await fastify.register(researchRoutes, { prefix: '/api/v1/research' });
  await fastify.register(reportRoutes, { prefix: '/api/v1/reports' });

  // v3.4 内容质量输入体系路由
  await fastify.register(v34ReportRoutes, { prefix: '/api/v1/quality/reports' });
  await fastify.register(v34HotTopicRoutes, { prefix: '/api/v1/quality/hot-topics' });
  await fastify.register(v34AssetRoutes, { prefix: '/api/v1/quality/assets' });
  
  // 社区话题抓取与归并路由 (v5.1)
  await fastify.register(communityTopicRoutes, { prefix: '/api/v1/quality/community' });
  
  // 流式大纲生成路由 (v5.1)
  await fastify.register(streamingOutlineRoutes, { prefix: '/api/v1/planning' });
  
  // 流式蓝军评审路由 (v5.2) - 实时 SSE 推送
  await fastify.register(streamingBlueTeamRoutes, { prefix: '/api/v1/streaming/blue-team' });
  
  // 流式串行评审路由 (v5.2) - 实时 SSE 推送
  await fastify.register(streamingSequentialRoutes, { prefix: '/api/v1/streaming/sequential' });

  // v4.0 智能审核与合规路由
  await fastify.register(v40ComplianceRoutes, { prefix: '/api/v1/compliance' });

  // v4.1 智能流水线编排路由
  await fastify.register(v41OrchestratorRoutes, { prefix: '/api/v1/orchestrator' });

  // v4.2 Stage 3 文稿生成增强路由
  await fastify.register(v42Stage3Routes, { prefix: '/api/v1/stage3' });

  // v4.3 预测 / v4.4 Copilot / v4.5 i18n 已下线（ADR-007 G3.3）：它们的表在库里从未存在，
  // 每个请求都 500。路由与服务文件、前端 /prediction /copilot /i18n 页面的删除见 G3.4 清单。
  // v4.2 stage3 保留：/stage3/versions 用的 draft_versions 存在，Stage3Editor 在用（annotations/chat 部分仍坏）。

  // 专家库路由 (v2.0) — 旧版 keyword matching

  // Expert Library 独立模块 (v3.0) — Cognitive Digital Twin（DB 播种推迟到 initDatabase 完成之后，避免与迁移竞态）
  const expertLibraryDeps = createPipelineDeps(query, undefined, undefined, generateEmbedding);
  const expertEngine = await createExpertEngine(expertLibraryDeps);
  initExpertEngineSingleton(expertEngine);
  await fastify.register(createExpertLibraryRouter(expertEngine), { prefix: '/api/v1/expert-library' });

  // Content Library 独立模块 (v7.0) — 结构化记忆与层级检索
  const contentLibraryEngine = createContentLibraryEngine(
    createContentLibraryPipelineDeps(query, undefined, generateEmbedding, undefined, withWorkspaceTx)
  );
  initContentLibraryEngineSingleton(contentLibraryEngine);
  await fastify.register(knowledgeViewRoutes, { prefix: '/api/v1/knowledge' });
  await fastify.register(momentRoutes, { prefix: '/api/v1/moments' });
  // 账号资料（昵称）：登录账号自己的展示名，与 /api/auth/me 返回的 user.name 同一字段
  await fastify.register(registerAccountRoutes, { prefix: '/api/v1/account', db: { query } });
  // 跨工作区访问诊断：页面无权访问/404 时检查当前用户已加入的其他工作区是否拥有该资源权限
  await fastify.register(registerWorkspaceAccessRoutes, {
    prefix: '/api/v1/workspace-access',
    runInWorkspace: withWorkspaceTx,
  });
  await fastify.register(ingestRoutes, { prefix: '/api/v1/knowledge/ingest' });
  await fastify.register(createContentLibraryRouter(contentLibraryEngine), { prefix: '/api/v1/content-library' });

  // Meeting Notes 独立模块 (PR1 骨架) — 一库多视图 (人物/项目/知识/会议本身) + 运行/版本 + 跨会议纵向
  // 依赖 expert-library（experts.invoke）与 services/expert-application（strategy resolver）
  // PR1 仅暴露 /health；后续 PR 逐步补齐 parse / axes / runs / longitudinal
  const mnDbAdapter = createMeetingNotesDBAdapter(query, withWorkspaceTx);
  // 共享 event bus — meeting-notes publish, CEO subscribe (g1 auto-enqueue 等跨模块联动)
  // mn.relation.changed / meeting.analyzed 经 kernel_outbox 投递，CEO 的 L4 dirty 订阅才收得到（ADR-006 P6.8）
  const sharedEventBus = createMeetingNotesEventBus();
  // The engine can resume queued runs immediately, before schedulers start.
  const slots = modelSlotSettings();
  if (slots) registerAccountSlots(createPool(), slots.account, slots.limit, slots.vault);
  const meetingNotesEngine = createMeetingNotesEngine(
    createMeetingNotesDeps({
      db: mnDbAdapter,
      eventBus: sharedEventBus,
      embedding: createSemanticEmbeddingAdapter(),
      // Local ASR-like parser — reads assets.content, regex-splits speakers/timestamps,
      // persists segment stats into assets.metadata.parse. Replaces the noop adapter
      // that previously made step3 "ingest" stage observable but inert.
      assetsAi: createLocalAssetsAiAdapter(mnDbAdapter),
      experts: createPipelineExpertsAdapter({
        invoke: async (req) => expertEngine.invoke(req as any),
      }),
      expertApplication: createPipelineExpertApplicationAdapter({
        resolveForMeetingKind: (kind) => {
          const strategy = resolveStrategyForMeeting(kind);
          if (!strategy || !strategy.default) return null;
          if (strategy.preset === 'lite' || strategy.preset === 'standard' || strategy.preset === 'max') {
            return { preset: strategy.preset, default: strategy.default };
          }
          return null;
        },
        shouldSkipExpertAnalysis,
      }),
    }),
    // GLM 并行会 429——批量导入时用 MN_RUN_CONCURRENCY=1 串行
    { runConcurrency: RunQueue.concurrencyFromEnv() },
  );
  initMeetingNotesEngineSingleton(meetingNotesEngine);
  await fastify.register(createMeetingNotesRouter(meetingNotesEngine), { prefix: '/api/v1/meeting-notes' });

  // CEO 决策驾驶舱模块 — 双模主壳 + 6 房间 + Panorama + 外脑图书馆
  // 跨模块仅走 engine 接口，不直接 SQL 跨表
  //
  // LLM 适配器有两条路径，按 CEO_LLM_PROVIDER 切换：
  //   - 'claude-cli' (默认在 worker，用本机已登录的 claude CLI，不需要 API key)
  //   - 'service'    (services/llm.ts → Kimi/Claude/OpenAI HTTP，需要对应 API key)
  // 若没显式设 CEO_LLM_PROVIDER，CLAUDE_CLI_BIN 存在 + 没任何 *_API_KEY 时也自动切到 claude-cli
  const ceoProviderEnv = (process.env.CEO_LLM_PROVIDER || '').trim().toLowerCase();
  const useCeoClaudeCli =
    ceoProviderEnv === 'claude-cli' ||
    (ceoProviderEnv === '' && !!process.env.CLAUDE_CLI_BIN && !hasAvailableLLM());
  const ceoLlmAdapter = useCeoClaudeCli
    ? createClaudeCliCeoLLMAdapterV2({
        binPath: process.env.CLAUDE_CLI_BIN || undefined,
        model: process.env.CEO_CLAUDE_CLI_MODEL || process.env.CLAUDE_CLI_MODEL || undefined,
        timeoutMs: Number(process.env.CEO_CLAUDE_CLI_TIMEOUT_MS) || undefined,
      })
    : createServiceLLMCeoAdapter({
        hasAvailable: hasAvailableLLM,
        available: getAvailableLLMs,
        generateWithClaude,
        generateWithKimi,
        generateWithOpenAI,
      });
  const ceoEngine = createCeoEngine(
    createCeoPipelineDeps({
      dbQuery: query,
      meetingNotesEngine,
      expertEngine: expertEngine as any,
      contentLibraryEngine: contentLibraryEngine as any,
      llm: ceoLlmAdapter,
    }),
  );
  console.log(
    `🪞 CEO LLM adapter: ${useCeoClaudeCli ? `claude-cli (${process.env.CLAUDE_CLI_BIN || 'claude'})` : ceoLlmAdapter.isAvailable() ? 'service (Kimi/Claude/OpenAI)' : 'stub (no API key)'}`,
  );
  initCeoEngineSingleton(ceoEngine);
  await fastify.register(createCeoRouter(ceoEngine), { prefix: '/api/v1/ceo' });

  // 跨模块: meeting parsed → CEO g1 自动入队 (Phase 1 leftover)
  // 不在 CeoEngine 内做，是为了保留模块依赖方向 (mn 不知道 ceo)，由 server.ts 编排
  sharedEventBus.subscribe(MEETING_NOTES_EVENTS.MEETING_PARSED, async (payload) => {
    const assetId = (payload as { assetId?: string })?.assetId;
    if (!assetId) return;
    try {
      await ceoEngine.enqueueRun({
        axis: 'g1',
        metadata: {
          targetMeetingId: assetId,
          source: 'auto',
          currentStep: 'auto-enqueued-from-mn-parse',
          triggeredBy: 'mn.meeting.parsed',
        },
      });
    } catch (e) {
      // 非致命: CEO 入队失败不阻塞 mn 解析流程
      console.warn('[ceo g1 auto-enqueue] failed:', (e as Error).message);
    }
  });

  // 收藏路由 (v5.1.1)
  await fastify.register(favoritesRoutes, { prefix: '/api/v1/favorites' });

  // 情感分析路由 (v2.2)
  await fastify.register(sentimentRoutes, { prefix: '/api/v1/sentiment' });
  await fastify.register(sentimentRoutes, { prefix: '/api/v1/quality/sentiment' });

  // Public API routes (v3.0)
  await fastify.register(publicAPIRoutes, { prefix: '/api/v3' });

  // Dashboard LLM 路由
  await fastify.register(llmRoutes, { prefix: '/api/llm' });
  
  // LangGraph 流水线路由 (独立模块)

  // v6.1: AI 批量处理路由 (RSS)
  await fastify.register(aiProcessingRoutes, { prefix: '/api/v1/ai' });
  
  // v6.2: Assets AI 批量处理路由
  await fastify.register(assetsAIProcessingRoutes, { prefix: '/api/v1/ai/assets' });

  // 统一领域 taxonomy 路由（/assets + /content-library + /expert-library 共用）
  await fastify.register(taxonomyRoutes, { prefix: '/api/v1/taxonomy' });

  fastify.setErrorHandler(errorHandler);

  fastify.setNotFoundHandler(async (request, reply) => {
    reply.status(404);
    return {
      error: 'Not Found',
      message: `Route ${request.method} ${request.url} not found`,
      code: 'ROUTE_NOT_FOUND'
    };
  });

  const PORT = parseInt(process.env.PORT || '3006', 10);
  const HOST = process.env.HOST || '0.0.0.0';
  const schedulerStaggerMs = Math.max(0, parseInt(process.env.STARTUP_TASK_STAGGER_MS || '15000', 10));
  const taxonomyBootstrap = process.env.TAXONOMY_BOOTSTRAP !== 'false';

  // Worker-only 模式：把这个进程跑成 RunEngine 执行器，不开 HTTP server。
  // 用法：MN_WORKER_ONLY=true npx tsx src/server.ts
  // 配合 API 进程的 MN_API_ONLY=true，把 claude-cli 执行从 tsx watch 进程里剥离，
  // dev 重启不再杀掉跑了一半的 run。
  const workerOnly = process.env.MN_WORKER_ONLY === 'true';
  try {
    if (!workerOnly) {
      await fastify.listen({ port: PORT, host: HOST });
      console.log(`🚀 Content Pipeline API running at http://${HOST}:${PORT}`);
      console.log(`📚 Health Check: http://${HOST}:${PORT}/health`);
    } else {
      // 诊断端口只认 MN_WORKER_DIAG_PORT（默认 3100），不沿用 PORT：同机运行时二者相同，
      // 127.0.0.1 上的 API 请求会被诊断服务截走（2026-12-10）。配置问题随启动日志显示。
      const diagPort = resolveWorkerDiagnosticsPort();
      console.log(
        `👷 Meeting-notes worker process started (MN_WORKER_ONLY=true) — no HTTP server; diagnostics port ${diagPort.port}`
          + (diagPort.warnings.length ? ` ⚠️ ${diagPort.warnings.join('；')}` : ''),
      );
      // 2026-12-08 laptop-worker：起 localhost-only 诊断端点（queue.concurrency / worker 路由，
      // 无正文无密钥）+ 并发热更新监听（MN_RUN_CONCURRENCY_FILE，默认 ~/worker/.mn-run-concurrency）
      try {
        const { startWorkerDiagnosticsServer, startConcurrencyFileSync } =
          await import('./modules/meeting-notes/runs/workerDiagnostics.js');
        const envConcurrency = RunQueue.concurrencyFromEnv();
        startWorkerDiagnosticsServer({ runEngine: meetingNotesEngine.runEngine, envConcurrency });
        startConcurrencyFileSync(meetingNotesEngine.runEngine);
      } catch (e) {
        console.warn('[Server] worker diagnostics server failed to start:', (e as Error).message);
      }
    }

    try {
      const bootMode = databaseBootMode(workerOnly);
      if (bootMode === 'connect') {
        await ensureDbPoolConnected();
      } else if (process.env.DATABASE_URL || process.env.DB_HOST) {
        if (bootMode === 'migrate') {
          console.log('[Server] Running database migrations / schema setup…');
          await initDatabase();
        } else {
          console.log('[Server] DB auto-migrate disabled, only checking connectivity');
          await ensureDbPoolConnected();
          await ensureRuntimePerformanceIndexes();
          // meeting-notes / CEO 模块迁移与全量 init 解耦（mn_runs.axis=g3 等依赖顺序）
          // 失败必须直接抛 → 外层 catch 走 process.exit(1)。
          // Why: 早先这里包了 try/console.warn，结果 028 因 schema 权限失败被静默吞掉，
          //      mn_scopes.dirty_at 缺列，bindMeeting 全部 500。静默 warning ≠ 安全降级。
          // 启动迁移带 lock_timeout：表被其它会话长事务占用时让出锁队列并重试，避免整个 API 挂死
          const bootSql = withBootLockTimeout(query);
          // G3.3：经 kernel_migrations 账本，只跑未应用/改过的文件；bootSql 管执行，query 管读写账本
          await ensureMeetingNotesModuleSchema(bootSql, query);
          await ensureCeoModuleSchema(bootSql, query);
          await ensureKnowledgeSchema(bootSql, query);
        }
        // 账号体系基础表幂等建表 + 种子（与 DB_AUTO_MIGRATE 解耦：始终保证 auth 可用）
        try {
          await setupAuthSchema();
        } catch (err) {
          console.warn('[Server] setupAuthSchema warning:', (err as Error).message);
        }
        console.log('✓ Database connected');

        if (taxonomyBootstrap) {
          try {
            await ensureTaxonomySchema();
            const { upserted } = await taxonomySync('boot');
            console.log(`🏷  Taxonomy ready (${upserted} nodes seeded/updated)`);
          } catch (err) {
            console.warn('[Server] Taxonomy bootstrap skipped:', (err as Error).message);
          }
        } else {
          console.log('🏷  Taxonomy bootstrap disabled (TAXONOMY_BOOTSTRAP=false)');
        }
      }
    } catch (e) {
      console.error('[Server] Database init failed:', e);
      process.exit(1);
    }
    if (isHttpReplica()) {
      resolveDbReady();
      return;
    }
    // 定时任务与后台消费者：谁在哪个进程跑，见 jobs/registry.ts（ADR-007 G5.1）
    const role = roleFromEnv();
    const jobCtx: JobContext = {
      query, withWorkspaceTx, contentLibraryEngine, meetingNotesEngine, ceoEngine, createPool,
      onClose: (stop) => { closeHandlers.push(stop); },
      logError: (err, msg) => fastify.log.error(err, msg),
    };
    await startJobs(role, 'consumers', jobCtx);
    resolveDbReady();

    const directoryWatcherEnabled = process.env.DIRECTORY_WATCHER_ENABLED === 'true';
    if (directoryWatcherEnabled) {
      // Initialize directory watcher service
      const watcherService = getDirectoryWatcherService();
      await watcherService.initialize();
      console.log('📁 Directory watcher enabled');
    } else {
      console.log('📁 Directory watcher disabled (set DIRECTORY_WATCHER_ENABLED=true to enable)');
    }

    // worker 进程消费 mn_runs、远程信息图队列，并按机器绑定启用时刻任务
    const started = await startJobs(role, 'schedulers', jobCtx, { staggerMs: schedulerStaggerMs });
    console.log(`[jobs] ${role} 进程已启动：${started.join(', ') || '无'}`);

    // RSS 自动采集已整合，可通过 /api/v1/quality/rss-sources/crawl 接口手动触发
    // 或配置定时任务调用 collectAllFeeds()
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
}

main();
