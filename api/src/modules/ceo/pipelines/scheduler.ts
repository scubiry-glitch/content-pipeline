// CEO · 定时调度
//
// - g5 棱镜聚合：每周日 21:00 自动入队 (PR12 起生效)
// - 开发期：进程启动后 30 秒入队一次，便于本地验证
// - 派生数据（不走 LLM）：每日 04:30（服务器本地时间 = 悉尼）刷新注意力分配，供 Compass / Tower / 规划台
// - 同一档把 dirty 的房间 L4 生成项入队（l4/autoRefresh.ts，每项每 7 天最多一次）
// - 工作日 08:30：CEO 每日焦点卡（决策晨报，CEO_DAILY_PUSH_AUTO=1）
// - 每日 08:30（北京时间，含周末）：每日一笺飞书推送（知识库助手，MOMENT_DAILY_PUSH_AUTO 未设时跟随 CEO_DAILY_PUSH_AUTO）
// - 工作日 13:00：知识看板日报（昨日信号三分类，与焦点卡错峰；KB_DAILY_PUSH_AUTO 未设时跟随 CEO_DAILY_PUSH_AUTO）

import type { CeoEngineDeps } from '../types.js';
import { readMomentDailyPushConfig, readMomentWorkspaceApps } from '../../../config/momentDailyPush.js';
import { enqueueCeoRun } from './runQueue.js';
import { refreshAttentionForActiveScopes } from '../aggregators/attention-alloc.js';
import { aggregateTimeRoi } from '../aggregators/time-roi.js';
import { enqueueDirtyCeoL4, type AutoRefreshResult } from '../l4/autoRefresh.js';
import { getPlanningBundle } from '../planning/service.js';
import { pushDailyFocusToFeishu } from '../planning/feishuPush.js';
import { boundDestinations } from '../planning/dailyPushSettings.js';
import {
  getKnowledgeDailyDigest,
  isMomentPushWindow,
  momentPushClock,
  pushDailyMomentToFeishu,
} from '../../content-library/index.js';
import { pushKnowledgeDigestToFeishu, resolveDigestDestination } from '../planning/kbDigestPush.js';

interface SchedulerHooks {
  refreshAttention?: (deps: CeoEngineDeps) => Promise<{ scopes: number; inserted: number; failed: number }>;
  refreshTimeRoi?: (deps: CeoEngineDeps) => Promise<{ inserted: number; weeks: string[] }>;
  refreshL4?: (deps: CeoEngineDeps) => Promise<AutoRefreshResult>;
  runDailyPush?: (deps: CeoEngineDeps) => Promise<{ pushed: number; skipped: number }>;
  runKbDigestPush?: (deps: CeoEngineDeps) => Promise<{ pushed: number; skipped: number }>;
  runMomentPush?: (deps: CeoEngineDeps, now: Date) => Promise<{ pushed: number; skipped: number; failed?: number }>;
}

/** CEO 每日焦点：工作日 08:30 档遍历绑定工作区推送晨间卡 */
async function runAutoDailyFocusPush(deps: CeoEngineDeps): Promise<{ pushed: number; skipped: number }> {
  const wsRes = await deps.db.query(`SELECT id::text FROM workspaces WHERE is_shared IS NOT TRUE LIMIT 20`).catch(() => ({ rows: [] as any[] }));
  let pushed = 0;
  let skipped = 0;
  for (const row of wsRes.rows as Array<{ id: string }>) {
    const dests = boundDestinations(row.id);
    if (dests.size === 0) {
      skipped++;
      continue;
    }
    try {
      const bundle = await getPlanningBundle(deps.db, row.id);
      // 含 secret 条目必须人工确认，自动定时通道不绕过外发门禁
      if (bundle.highestConfidentiality === 'secret') {
        skipped++;
        continue;
      }
      const res = await pushDailyFocusToFeishu(deps.db, {
        workspaceId: row.id,
        bundle,
        boundDestinationsOnly: true,
        actorId: 'system:ceo-scheduler',
        appBaseUrl: process.env.APP_PUBLIC_BASE_URL ?? process.env.APP_BASE_URL ?? null,
      });
      if (res.delivered) pushed++;
      else skipped++;
    } catch {
      skipped++;
    }
  }
  return { pushed, skipped };
}

/** 知识看板日报（零 LLM，昨日信号三分类）：工作日 13:00 档遍历绑定工作区推送，与焦点卡错峰 */
async function runAutoKbDigestPush(deps: CeoEngineDeps): Promise<{ pushed: number; skipped: number }> {
  const wsRes = await deps.db.query(`SELECT id::text FROM workspaces WHERE is_shared IS NOT TRUE LIMIT 20`).catch(() => ({ rows: [] as any[] }));
  let pushed = 0;
  let skipped = 0;
  for (const row of wsRes.rows as Array<{ id: string }>) {
    try {
      const digest = await getKnowledgeDailyDigest(deps.db, row.id);
      const dest = await resolveDigestDestination(deps.db, row.id);
      if (!dest) {
        skipped++;
        continue;
      }
      // secret 条目触发门禁拦截时走 catch，自动定时通道不绕过
      const res = await pushKnowledgeDigestToFeishu(deps.db, {
        workspaceId: row.id,
        digest,
        chatId: dest.chatId,
        actorId: 'system:ceo-scheduler',
        appBaseUrl: process.env.APP_PUBLIC_BASE_URL ?? process.env.APP_BASE_URL ?? null,
      });
      if (res.delivered) pushed++;
      else skipped++;
    } catch {
      skipped++;
    }
  }
  return { pushed, skipped };
}

/** 每日一笺（北京时间约 08:30，每天含周末）：遍历绑定工作区走本地飞书应用「知识库助手」各推 1 张未推信笺 */
async function runAutoMomentDailyPush(
  deps: CeoEngineDeps,
  now = new Date(),
): Promise<{ pushed: number; skipped: number; failed: number }> {
  const wsRes = await deps.db
    .query(`SELECT id::text, name FROM workspaces WHERE is_shared IS NOT TRUE LIMIT 20`)
    .catch(() => ({ rows: [] as Array<{ id: string; name?: string }> }));
  let pushed = 0;
  let skipped = 0;
  let failed = 0;
  const ownApps = readMomentWorkspaceApps();
  for (const row of wsRes.rows as Array<{ id: string; name?: string }>) {
    const own = ownApps.get(row.id);
    const dest = own ? { chatId: own.chatId } : await resolveDigestDestination(deps.db, row.id).catch(() => null);
    if (!dest) {
      skipped++;
      continue;
    }
    try {
      const cfg = readMomentDailyPushConfig();
      const res = await pushDailyMomentToFeishu(deps.db, {
        workspaceId: row.id,
        workspaceName: row.name ?? null,
        chatId: dest.chatId,
        ...(own ? { appId: own.appId, appSecret: own.appSecret } : {}),
        now,
        actorId: 'system:ceo-scheduler',
        appBaseUrl: cfg.appBaseUrl,
      });
      if (res.delivered) pushed++;
      else skipped++;
    } catch {
      failed++;
    }
  }
  return { pushed, skipped, failed };
}

export class CeoScheduler {
  private weeklyTimer: NodeJS.Timeout | null = null;
  private bootTimer: NodeJS.Timeout | null = null;
  private dailyTimer: NodeJS.Timeout | null = null;
  private lastDerivedDay: string | null = null;
  private lastWorkdayPushDay: string | null = null;
  private lastKbPushDay: string | null = null;
  private lastMomentPushDay: string | null = null;

  constructor(private readonly deps: CeoEngineDeps, private readonly hooks: SchedulerHooks = {}) {}

  start(): void {
    // 启动 30 秒后跑一次 g5 (开发期方便验证)
    this.bootTimer = setTimeout(() => {
      enqueueCeoRun(this.deps, { axis: 'panorama-aggregate', metadata: { source: 'boot-tick' } }).catch(() => {});
    }, 30_000);
    if (typeof this.bootTimer.unref === 'function') this.bootTimer.unref();

    // 每小时检查一次是否到周日 21:00 (避免引入 cron 库)
    this.weeklyTimer = setInterval(() => this.maybeWeeklyTick(), 60 * 60 * 1000);
    if (typeof this.weeklyTimer.unref === 'function') this.weeklyTimer.unref();

    // 每 10 分钟检查一次：04:30 档（派生数据日刷新）+ 工作日 08:30 档（晨间飞书焦点卡）+ 北京时间 08:30 档（每日一笺）+ 工作日 13:00 档（知识看板日报）
    this.dailyTimer = setInterval(() => {
      const now = new Date();
      void this.maybeDailyDerivedTick(now);
      void this.maybeWorkdayPushTick(now);
      void this.maybeMomentDailyPushTick(now);
      void this.maybeKbDigestTick(now);
    }, 10 * 60 * 1000);
    if (typeof this.dailyTimer.unref === 'function') this.dailyTimer.unref();

    console.log('[CeoScheduler] started (g5 boot tick + hourly check + daily derived 04:30 + workday focus push 08:30 + daily moment push 08:30 BJT + kb digest push 13:00)');
  }

  stop(): void {
    if (this.bootTimer) clearTimeout(this.bootTimer);
    if (this.weeklyTimer) clearInterval(this.weeklyTimer);
    if (this.dailyTimer) clearInterval(this.dailyTimer);
    this.dailyTimer = null;
    this.bootTimer = null;
    this.weeklyTimer = null;
  }

  private async maybeWeeklyTick(): Promise<void> {
    const now = new Date();
    if (now.getDay() === 0 && now.getHours() === 21) {
      // 当前小时已经入过队就跳过（用 metadata 防重）
      const r = await this.deps.db.query(
        `SELECT 1 FROM mn_runs
          WHERE module = 'ceo' AND axis = 'panorama-aggregate'
            AND created_at > NOW() - INTERVAL '2 hours'
          LIMIT 1`,
      );
      if (r.rows.length === 0) {
        await enqueueCeoRun(this.deps, { axis: 'panorama-aggregate', metadata: { source: 'weekly-tick' } });
      }
    }
  }

  /** 工作日（周一至周五）08:30 档主动推送晨间焦点卡；默认需显式开启 CEO_DAILY_PUSH_AUTO=1 */
  async maybeWorkdayPushTick(now: Date): Promise<void> {
    const enabled = process.env.CEO_DAILY_PUSH_AUTO === '1' || Boolean(this.hooks.runDailyPush);
    if (!enabled) return;
    const dow = now.getDay();
    if (dow === 0 || dow === 6) return; // 周末不推晨间焦点
    if (now.getHours() !== 8 || now.getMinutes() < 30) return;
    const day = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
    if (this.lastWorkdayPushDay === day) return;
    this.lastWorkdayPushDay = day;
    try {
      const runner = this.hooks.runDailyPush ?? runAutoDailyFocusPush;
      const res = await runner(this.deps);
      console.log(`[CeoScheduler] workday daily push: pushed=${res.pushed}, skipped=${res.skipped}`);
    } catch (err) {
      console.warn('[CeoScheduler] workday daily push failed:', (err as Error)?.message ?? err);
    }
  }

  /**
   * 工作日（周一至周五）13:00 档推送知识看板日报（昨日信号三分类）。
   * 与 08:30 焦点卡错峰：13:00 悉尼 ≈ 10:00 北京，两侧都在工作时段，且 48h 高热窗口已含当天上午证据。
   * 开关：KB_DAILY_PUSH_AUTO=1 强制开 / =0 强制关；未设置时跟随 CEO_DAILY_PUSH_AUTO（或存在 runKbDigestPush hook）。
   */
  async maybeKbDigestTick(now: Date): Promise<void> {
    const flag = process.env.KB_DAILY_PUSH_AUTO;
    const enabled =
      flag === '1' ||
      (flag !== '0' && (process.env.CEO_DAILY_PUSH_AUTO === '1' || Boolean(this.hooks.runKbDigestPush)));
    if (!enabled) return;
    const dow = now.getDay();
    if (dow === 0 || dow === 6) return; // 周末不推知识日报
    if (now.getHours() !== 13) return;
    const day = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
    if (this.lastKbPushDay === day) return;
    this.lastKbPushDay = day;
    try {
      const runner = this.hooks.runKbDigestPush ?? runAutoKbDigestPush;
      const res = await runner(this.deps);
      console.log(`[CeoScheduler] kb digest push: pushed=${res.pushed}, skipped=${res.skipped}`);
    } catch (err) {
      console.warn('[CeoScheduler] kb digest push failed:', (err as Error)?.message ?? err);
    }
  }

  /**
   * 每日（含周末）北京时间 08:30 档向绑定群推送 1 张未推过的信笺（走本地飞书应用「知识库助手」）。
   * 开关：MOMENT_DAILY_PUSH_AUTO=1 强制开 / =0 强制关；未设置时跟随 CEO_DAILY_PUSH_AUTO（或存在 runMomentPush hook）。
   */
  async maybeMomentDailyPushTick(now: Date): Promise<void> {
    const cfg = readMomentDailyPushConfig();
    const enabled = cfg.autoEnabled || Boolean(this.hooks.runMomentPush);
    if (!enabled) return;
    if (!isMomentPushWindow(now, cfg.timeZone)) return;
    const { day } = momentPushClock(now, cfg.timeZone);
    if (this.lastMomentPushDay === day) return;
    try {
      const runner = this.hooks.runMomentPush ?? runAutoMomentDailyPush;
      const res = await runner(this.deps, now);
      if (!res.failed) this.lastMomentPushDay = day;
      process.stdout.write(
        `[CeoScheduler] daily moment push: pushed=${res.pushed}, skipped=${res.skipped}, failed=${res.failed ?? 0}\n`,
      );
    } catch (err) {
      process.stderr.write(`[CeoScheduler] daily moment push failed: ${(err as Error)?.message ?? String(err)}\n`);
    }
  }

  /** 每日 04:30 起的 04 点档刷新派生数据；同一天只跑一次（进程内记忆，重复跑也是幂等的） */
  async maybeDailyDerivedTick(now: Date): Promise<void> {
    if (now.getHours() !== 4 || now.getMinutes() < 30) return;
    const day = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
    if (this.lastDerivedDay === day) return;
    this.lastDerivedDay = day;
    try {
      const refresh = this.hooks.refreshAttention ?? refreshAttentionForActiveScopes;
      const res = await refresh(this.deps);
      console.log(`[CeoScheduler] attention-alloc refreshed: ${res.scopes} scopes, ${res.inserted} rows, ${res.failed} failed`);
    } catch (err) {
      console.warn('[CeoScheduler] attention-alloc refresh failed:', (err as Error)?.message ?? err);
    }
    try {
      const refreshRoi = this.hooks.refreshTimeRoi ?? ((d) => aggregateTimeRoi(d, 'system'));
      const res = await refreshRoi(this.deps);
      console.log(`[CeoScheduler] time-roi refreshed: ${res.inserted} weeks`);
    } catch (err) {
      console.warn('[CeoScheduler] time-roi refresh failed:', (err as Error)?.message ?? err);
    }
    // L4：把过期的房间生成项入队（每个生成项最多每 7 天一次；输入没变时 runHandlers 跳过 LLM）
    try {
      const refreshL4 = this.hooks.refreshL4 ?? enqueueDirtyCeoL4;
      const res = await refreshL4(this.deps);
      if (!res.disabled) console.log(`[CeoScheduler] l4 auto-refresh: picked ${res.picked}, enqueued ${res.enqueued}, failed ${res.failed}`);
    } catch (err) {
      console.warn('[CeoScheduler] l4 auto-refresh failed:', (err as Error)?.message ?? err);
    }
  }
}
