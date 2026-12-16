/**
 * 定时任务 / 后台消费者注册表（ADR-007 G5.1）
 *
 * 一张表回答"哪个进程跑什么"：
 *   - api    进程：`npx tsx src/server.ts`（Mac mini，开 HTTP）
 *   - worker 进程：`MN_WORKER_ONLY=true npx tsx src/server.ts`（如 laptop-worker，不开 HTTP）
 *   - moments 进程：火山北京的独立小笺任务，不加载会议引擎、其他队列或迁移。
 * 通用定时任务只在 api 进程跑。小笺任务必须显式绑定主机和身份。
 *
 * 顺序、错峰、日志文案、失败策略与 G5.1 之前 server.ts 里的写法逐项一致：
 *   - failure 'fatal'：异常向上抛 → server.ts 外层 catch → process.exit(1)（原来没包 try 的那些）
 *   - failure 'warn' ：打印"…启动失败（不影响其他服务）"继续（原来包了 try 的那些）
 *   - stagger：本任务启用后等 STARTUP_TASK_STAGGER_MS 再启动下一个（失败也等，同原写法）
 * 新增定时任务：在这里加一项，不要再往 server.ts 写 `if (workerOnly)`。
 */
import { registerAccountSlots } from '../kernel/operations/accountSlots.js';
import { createDispatch, type Dispatch, type Feature } from '../kernel/operations/dispatch.js';
import { attendanceWorkerEnabled } from '../config/attendance.js';
import { momentWorkerEnabled } from '../config/momentWorker.js';
import type { QueryResult } from 'pg';
import type { ContentLibraryEngine } from '../modules/content-library/ContentLibraryEngine.js';
import type { MeetingNotesEngine } from '../modules/meeting-notes/MeetingNotesEngine.js';
import type { withWorkspaceTx as WithWorkspaceTx } from '../kernel/workspace/index.js';

export type ProcessRole = 'api' | 'worker' | 'moments';

export interface JobContext {
  dispatch?: Dispatch;
  query: (text: string, params?: any[]) => Promise<QueryResult<any>>;
  withWorkspaceTx: typeof WithWorkspaceTx;
  contentLibraryEngine: ContentLibraryEngine;
  meetingNotesEngine: MeetingNotesEngine;
  ceoEngine: { startScheduler(): void };
  /** 进程关闭时要停的东西（outbox 订阅等） */
  onClose: (stop: () => Promise<void> | void) => void;
  /** outbox 消费者报错时的日志出口（Fastify logger） */
  logError: (err: unknown, msg: string) => void;
  createPool: () => unknown;
}

export interface JobDef {
  id: string;
  runsIn: ProcessRole[];
  /** consumers：DB 就绪后、resolveDbReady 前启动；schedulers：目录监听之后按表顺序启动 */
  phase: 'consumers' | 'schedulers';
  /** 返回字符串 = 未启用的原因（会打印）；返回 null = 未启用且不打印；返回 true = 启用 */
  enabled?: (env: NodeJS.ProcessEnv) => true | string | null;
  failure: 'fatal' | 'warn';
  /** failure='warn' 时的告警前缀 */
  warnPrefix?: string;
  stagger?: boolean;
  /** 返回启动成功后要打印的日志（可无） */
  start: (ctx: JobContext, env: NodeJS.ProcessEnv) => Promise<string | void>;
}

const hasDb = (env: NodeJS.ProcessEnv) => Boolean(env.DATABASE_URL || env.DB_HOST);

type MomentJobContext = Pick<JobContext, 'query' | 'withWorkspaceTx' | 'onClose' | 'dispatch'>
  | { standalone: () => Promise<void> };

// The standalone entrypoint supplies no server engines, migration runner or shared pool.
export const sourceMomentJob = {
  id: 'source-moments',
  runsIn: ['api', 'worker', 'moments'],
  phase: 'schedulers',
  failure: 'warn',
  enabled: momentWorkerEnabled,
  async start(ctx: MomentJobContext, env: NodeJS.ProcessEnv) {
    if ('standalone' in ctx) {
      if (momentWorkerEnabled(env) !== true || env.WORKER_ID !== 'volcano-beijing') {
        throw Error('小笺启动方式或主机不匹配');
      }
      const { getWorkerId } = await import('../modules/run-routing/index.js');
      if (getWorkerId() !== 'volcano-beijing') throw Error('小笺 worker 路由身份不匹配');
      return ctx.standalone();
    }
    if (env.WORKER_ID === 'volcano-beijing') {
      if (!ctx.dispatch || env.MN_WORKER_ONLY !== 'true' || momentWorkerEnabled(env) !== true)
        throw Error('北京信笺必须使用已绑定的统一 Worker');
      const { startStandalone } = await import('../scripts/moment-worker.js');
      ctx.onClose(await startStandalone(env, message => process.stdout.write(message + '\n'), ctx.dispatch));
      return;
    }
    const expected = env.WORKER_ID === 'local-mac' ? 'local-mac' : 'laptop-worker';
    if (momentWorkerEnabled(env) !== true || env.WORKER_ID !== expected) {
      throw Error('小笺启动方式或主机不匹配');
    }
    const { getWorkerId } = await import('../modules/run-routing/index.js');
    if (getWorkerId() !== expected) throw Error('小笺 worker 路由身份不匹配');
    const { startMomentWorker } = await import('../modules/content-library/moments/worker.js');
    if (!ctx.dispatch) throw Error('信笺任务等待调度器');
    const task = startMomentWorker({ query: ctx.query, withWorkspaceTx: ctx.withWorkspaceTx, env, dispatch: ctx.dispatch });
    ctx.onClose(task.stop);
  },
} satisfies JobDef;

export const JOBS: JobDef[] = [
  {
    id: 'workspace-meeting-push', runsIn: ['api'], phase: 'consumers',
    enabled: env => hasDb(env) ? true : null, failure: 'warn',
    async start(ctx) {
      const { startWorkspacePushWorker } = await import('../modules/meeting-notes/notifications/worker.js');
      const stop = startWorkspacePushWorker({query:ctx.query},ctx.withWorkspaceTx,
        code=>ctx.logError(new Error(code),'Workspace meeting push failed'));
      ctx.onClose(stop);
    },
  },
  // ── 消费者 ──
  {
    id: 'outbox-doc-ingested',
    runsIn: ['api'],
    phase: 'consumers',
    enabled: (env) => (hasDb(env) && env.KERNEL_OUTBOX !== '0' ? true : null),
    failure: 'fatal',
    async start(ctx) {
      const [{ subscribe }, { DOCUMENT_CONSUMER, consumeDocument }] = await Promise.all([
        import('../kernel/events/index.js'),
        import('../modules/content-library/documents/consumer.js'),
      ]);
      const sub = subscribe(ctx.createPool() as Parameters<typeof subscribe>[0], DOCUMENT_CONSUMER, 'doc.ingested', consumeDocument, {
        onError: (err) => ctx.logError(err, 'Document outbox consumer failed'),
      });
      ctx.onClose(() => sub.stop());
    },
  },

  // ── 统一节点调度 + 远程信息图（api 与 worker 均参与）──
  {
    id: 'dispatch',
    runsIn: ['api', 'worker'],
    phase: 'schedulers',
    failure: 'warn',
    enabled: (env) =>
      env.DISPATCH_DISABLED !== 'true' && (env.WORKER_ID === 'laptop-worker' || env.WORKER_ID === 'local-mac' || env.WORKER_ID === 'cloud-worker-14' || env.WORKER_ID === 'volcano-beijing')
        ? true
        : null,
    async start(ctx, env) {
      const { getWorkerId } = await import('../modules/run-routing/index.js');
      const worker = getWorkerId();
      if (worker !== 'laptop-worker' && worker !== 'local-mac' && worker !== 'cloud-worker-14' && worker !== 'volcano-beijing') throw Error('会议节点身份不匹配');
      if (worker === 'volcano-beijing' && (env.MN_WORKER_ONLY !== 'true' || momentWorkerEnabled(env) !== true))
        throw Error('北京统一 Worker 未绑定到指定主机');
      const { repairAttendance } = await import('../modules/meeting-notes/index.js');
      // 北京只接受明确指派的会议，信笺在专用连接池启动后追加能力。
      const cloud = worker === 'cloud-worker-14' || worker === 'volcano-beijing';
      const review = !cloud && attendanceWorkerEnabled();
      const features: Feature[] = [];
      if (env.MN_API_ONLY !== 'true') features.push('meeting');
      if (!cloud && env.CEO_API_ONLY !== 'true' && env.CEO_WORKER_DISABLE !== 'true') features.push('ceo');
      if (review) features.push('review');
      const dispatch = createDispatch({
        worker,
        query: ctx.query,
        tx: ctx.withWorkspaceTx,
        slots: ctx.meetingNotesEngine.runEngine.dispatchSlots,
        features,
        onReview: review
          ? async (ws) => {
              await ctx.withWorkspaceTx(ws, (db) => repairAttendance(db, ws, true));
            }
          : undefined,
      });
      ctx.meetingNotesEngine.runEngine.dispatchInstance = dispatch.instance;
      ctx.dispatch = dispatch;
      ctx.onClose(dispatch.stop);
    },
  },
  {
    id: 'remote-infographic-worker',
    runsIn: ['api', 'worker'],
    phase: 'schedulers',
    failure: 'warn',
    warnPrefix: '[Server] remote infographic worker failed to start:',
    enabled: (env) => {
      if (env.WORKER_ID === 'volcano-beijing') return null; // started once on the dedicated moments pool
      const explicit = env.CONTENT_INFOGRAPHIC_WORKER_ENABLED?.trim().toLowerCase();
      if (explicit === '0' || explicit === 'false') return '🖼️ [infographic-worker] 已禁用';
      if (explicit === 'true' || explicit === '1') return true;
      if (env.WORKER_ID === 'laptop-worker' || (env.MN_WORKER_ONLY === 'true' && !env.WORKER_ID)) {
        return '🖼️ [infographic-worker] 默认已迁移至 volcano-beijing（备援 local-mac），笔记本默认关闭；设 CONTENT_INFOGRAPHIC_WORKER_ENABLED=true 可启用兜底';
      }
      return hasDb(env) || env.WORKER_ID === 'local-mac' ? true : null;
    },
    async start(ctx, env) {
      const [{ startRemoteInfographicWorker }, { getWorkerId }] = await Promise.all([
        import('../modules/content-library/infographics/remoteWorker.js'),
        import('../modules/run-routing/index.js'),
      ]);
      const worker = startRemoteInfographicWorker({
        query: ctx.query,
        withWorkspaceTx: ctx.withWorkspaceTx,
        workerId: getWorkerId(),
        env,
        dispatch: ctx.dispatch,
      });
      ctx.onClose(worker.stop);
    },
  },

  sourceMomentJob,

  // ── api 进程定时任务（顺序即启动顺序）──
  {
    id: 'hot-score',
    runsIn: ['api'],
    phase: 'schedulers',
    failure: 'fatal',
    stagger: true,
    async start() {
      const { startHotScoreScheduler } = await import('../services/hotScoreScheduler.js');
      startHotScoreScheduler('*/30 * * * *');
      return '⏰ 热度分数定时更新已启动（每30分钟）';
    },
  },
  {
    // 默认关闭：rss_item_ai_analysis 表已废弃，老 scheduler 会无限撞 Kimi 429。
    id: 'rss-ai',
    runsIn: ['api'],
    phase: 'schedulers',
    enabled: (env) => (env.RSS_AI_SCHEDULER_ENABLED === 'true' ? true : '🤖 RSS AI 批量处理定时任务 disabled (set RSS_AI_SCHEDULER_ENABLED=true to enable)'),
    failure: 'fatal',
    stagger: true,
    async start() {
      const { aiScheduler } = await import('../services/ai/scheduler.js');
      aiScheduler.start();
      return '🤖 RSS AI 批量处理定时任务已启动（每15分钟）';
    },
  },
  {
    id: 'assets-ai',
    runsIn: ['api'],
    phase: 'schedulers',
    enabled: (env) => (env.ASSETS_AI_SCHEDULER_ENABLED === 'true' ? true : '📄 Assets AI 批量处理定时任务 disabled (set ASSETS_AI_SCHEDULER_ENABLED=true to enable)'),
    failure: 'fatal',
    stagger: true,
    async start() {
      const { assetsAIScheduler } = await import('../services/assets-ai/scheduler.js');
      assetsAIScheduler.start();
      return '📄 Assets AI 批量处理定时任务已启动（每30分钟）';
    },
  },
  {
    // 会议纪要采集：按每个 source.scheduleCron 独立调度
    id: 'meeting-note-ingest',
    runsIn: ['api'],
    phase: 'schedulers',
    failure: 'warn',
    warnPrefix: '🎙️ 会议纪要调度器启动失败（不影响其他服务）:',
    stagger: true,
    async start() {
      const { MeetingNoteChannelService } = await import('../services/meetingNoteChannel.js');
      const { getMeetingNoteScheduler } = await import('../services/meetingNoteScheduler.js');
      const mnSvc = new MeetingNoteChannelService();
      const mnSched = getMeetingNoteScheduler(mnSvc);
      mnSvc.setOnSourceChanged(() => mnSched.reload());
      await mnSched.start();
      return `🎙️ 会议纪要定时采集已启动（活跃 ${mnSched.activeCount} 个源，跳过 ${mnSched.skipped.length}）`;
    },
  },
  {
    id: 'content-library',
    runsIn: ['api'],
    phase: 'schedulers',
    failure: 'fatal',
    async start(ctx) {
      const { startContentLibraryScheduler } = await import('../modules/content-library/scheduler.js');
      startContentLibraryScheduler(ctx.contentLibraryEngine, undefined, {
        deltaReportInterval: 6 * 60 * 60 * 1000, // 每6小时生成增量报告
        freshnessCheckInterval: 24 * 60 * 60 * 1000, // 每24小时检查保鲜度
        factMaxAgeDays: 90,
      });
      return '📚 内容库定时任务已启动（增量报告每6h，保鲜度每24h）';
    },
  },
  {
    id: 'content-self-heal',
    runsIn: ['api'],
    phase: 'schedulers',
    failure: 'fatal',
    async start(ctx) {
      const { startSelfHealScheduler } = await import('../modules/content-library/quality/scheduler.js');
      startSelfHealScheduler({ query: ctx.query });
    },
  },
  {
    id: 'discussion-analysis',
    runsIn: ['api'],
    phase: 'schedulers',
    failure: 'fatal',
    async start(ctx) {
      const { startDiscussionAnalysisScheduler } = await import('../modules/content-library/discussions/scheduler.js');
      startDiscussionAnalysisScheduler({ query: ctx.query });
    },
  },
  {
    // ADR-006 P5.4：逐个工作区每日体检，结果写 content_qc_daily
    id: 'pipeline-qc',
    runsIn: ['api'],
    phase: 'schedulers',
    failure: 'warn',
    warnPrefix: '🩺 pipelineQC 调度器启动失败（不影响其他服务）:',
    async start(ctx) {
      const { startPipelineQcScheduler } = await import('../modules/content-library/qc/scheduler.js');
      startPipelineQcScheduler({ query: ctx.query, withWorkspace: ctx.withWorkspaceTx });
    },
  },
  {
    // ADR-006 阶段 2a：故事线重整——每日快照故事线成员、记录进出变更（只记录，不改线）
    id: 'storyline-reorg',
    runsIn: ['api'],
    phase: 'schedulers',
    enabled: (env) => (env.STORYLINE_REORG_DAILY === '0' ? '🧵 故事线重整已关闭（STORYLINE_REORG_DAILY=0）' : true),
    failure: 'warn',
    warnPrefix: '🧵 故事线重整调度器启动失败（不影响其他服务）:',
    async start(ctx) {
      const { startStorylineReorgScheduler, DEFAULT_REORG_CRON } = await import(
        '../modules/content-library/storylines/reorgScheduler.js'
      );
      startStorylineReorgScheduler({
        query: ctx.query,
        withWorkspace: ctx.withWorkspaceTx,
        logError: ctx.logError,
        // 阶段 2b：重整之后刷新各工作区的分组建议（只建议，不绑定）
        after: async () => {
          const { runScopeSuggestAll } = await import('../modules/meeting-notes/scope/suggestTriggers.js');
          const summary = await runScopeSuggestAll(ctx.query, { tx: ctx.withWorkspaceTx, logError: ctx.logError });
          const { refreshCandidates } = await import('../modules/meeting-notes/scope/candidates.js');
          const workspaces = await ctx.query('SELECT DISTINCT workspace_id FROM v_mn_meeting WHERE workspace_id IS NOT NULL');
          for (const { workspace_id } of workspaces.rows) {
            try {
              const result = await refreshCandidates(workspace_id, ctx.meetingNotesEngine.deps);
              if (result.error) ctx.logError(new Error(result.error), '新分组候选抽取中断 ' + workspace_id);
            }
            catch (err) { ctx.logError(err, '新分组候选刷新失败 ' + workspace_id); }
          }
          return summary;
        },
      });
      return `🧵 故事线重整已启动（${DEFAULT_REORG_CRON}，之后刷新分组建议）`;
    },
  },
  {
    // 订阅 mn.meeting.parsed → 自动入队 project 范围 run；每月 1 日 02:00 全库重算；每日规则后跑选题候选
    id: 'meeting-notes-module',
    runsIn: ['api'],
    phase: 'schedulers',
    failure: 'warn',
    warnPrefix: '🗓️ Meeting Notes scheduler 启动失败（不影响其他服务）:',
    async start(ctx) {
      const { startMeetingNotesScheduler } = await import('../modules/meeting-notes/scheduler.js');
      const { runDailyTopicCandidates } = await import('../modules/content-library/topics/candidates.js');
      const sched = startMeetingNotesScheduler(ctx.meetingNotesEngine, {
        afterDailyRules: async () => {
          const report = await runDailyTopicCandidates({ query: ctx.query });
          if (report.scopes || report.errors) console.info('[content-library] daily topic candidates', report);
        },
      });
      await sched.start();
      return '🗓️ Meeting Notes 模块 scheduler 启动（project auto / library monthly）';
    },
  },
  {
    id: 'ceo',
    runsIn: ['api'],
    phase: 'schedulers',
    failure: 'warn',
    warnPrefix: '🪞 CEO scheduler 启动失败（不影响其他服务）:',
    async start(ctx) {
      ctx.ceoEngine.startScheduler();
      return '🪞 CEO 模块 scheduler 启动（placeholder, PR4+ 接入规则流）';
    },
  },
];

/**
 * 不归注册表启动、但决定"谁执行"的引擎内执行器。列在这里只为一处可查，开关仍在各引擎构造里。
 */
export const ENGINE_EXECUTORS = [
  { id: 'mn-run-executor', where: 'RunEngine 构造时启动 RunQueue（两种进程都会构造）', off: 'MN_API_ONLY=true（API 进程交给 worker 执行）' },
  { id: 'ceo-run-queue', where: 'CeoEngine.startScheduler()（仅 api 进程调用，见 JOBS.ceo）', off: 'CEO_WORKER_DISABLE=true 或 CEO_API_ONLY=true' },
] as const;

export function roleFromEnv(env: NodeJS.ProcessEnv = process.env): ProcessRole {
  return env.MN_WORKER_ONLY === 'true' ? 'worker' : 'api';
}

export function jobsFor(role: ProcessRole, phase: JobDef['phase']): JobDef[] {
  return JOBS.filter((j) => j.runsIn.includes(role) && j.phase === phase);
}

export interface StartJobsOptions {
  env?: NodeJS.ProcessEnv;
  staggerMs?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: Pick<Console, 'log' | 'warn'>;
  /** 测试用：替换注册表 */
  jobs?: JobDef[];
}

/** 按表顺序启动某进程某阶段的任务；返回实际启动的 id */
export async function startJobs(role: ProcessRole, phase: JobDef['phase'], ctx: JobContext, opts: StartJobsOptions = {}): Promise<string[]> {
  const env = opts.env ?? process.env;
  const log = opts.log ?? console;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started: string[] = [];
  if (!opts.jobs && env.MN_MODEL_ACCOUNT && phase === 'schedulers') {
    registerAccountSlots(ctx.createPool() as Parameters<typeof registerAccountSlots>[0],
      env.MN_MODEL_ACCOUNT.trim(), Number(env.MN_MODEL_ACCOUNT_LIMIT ?? 2));
  }
  const list = opts.jobs ? opts.jobs.filter((j) => j.runsIn.includes(role) && j.phase === phase) : jobsFor(role, phase);
  for (const job of list) {
    const on = job.enabled ? job.enabled(env) : true;
    if (on !== true) {
      if (typeof on === 'string') log.log(on);
      continue;
    }
    try {
      const msg = await job.start(ctx, env);
      if (msg) log.log(msg);
      started.push(job.id);
    } catch (err) {
      if (job.failure === 'fatal') throw err;
      log.warn(job.warnPrefix ?? `[jobs] ${job.id} 启动失败（不影响其他服务）:`, (err as Error).message);
    }
    if (job.stagger && (opts.staggerMs ?? 0) > 0) await sleep(opts.staggerMs!);
  }
  return started;
}
