// CEO · 定时调度
//
// - g5 棱镜聚合：每周日 21:00 自动入队 (PR12 起生效)
// - 开发期：进程启动后 30 秒入队一次，便于本地验证
// - 派生数据（不走 LLM）：每日 04:30（服务器本地时间 = 悉尼）刷新注意力分配，供 Compass / Tower / 规划台
// - 同一档把 dirty 的房间 L4 生成项入队（l4/autoRefresh.ts，每项每 7 天最多一次）

import type { CeoEngineDeps } from '../types.js';
import { enqueueCeoRun } from './runQueue.js';
import { refreshAttentionForActiveScopes } from '../aggregators/attention-alloc.js';
import { aggregateTimeRoi } from '../aggregators/time-roi.js';
import { enqueueDirtyCeoL4, type AutoRefreshResult } from '../l4/autoRefresh.js';

interface SchedulerHooks {
  refreshAttention?: (deps: CeoEngineDeps) => Promise<{ scopes: number; inserted: number; failed: number }>;
  refreshTimeRoi?: (deps: CeoEngineDeps) => Promise<{ inserted: number; weeks: string[] }>;
  refreshL4?: (deps: CeoEngineDeps) => Promise<AutoRefreshResult>;
}

export class CeoScheduler {
  private weeklyTimer: NodeJS.Timeout | null = null;
  private bootTimer: NodeJS.Timeout | null = null;
  private dailyTimer: NodeJS.Timeout | null = null;
  private lastDerivedDay: string | null = null;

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

    // 每 10 分钟检查一次是否到 04:30 档（派生数据日刷新）
    this.dailyTimer = setInterval(() => { void this.maybeDailyDerivedTick(new Date()); }, 10 * 60 * 1000);
    if (typeof this.dailyTimer.unref === 'function') this.dailyTimer.unref();

    console.log('[CeoScheduler] started (g5 boot tick + hourly check + daily derived 04:30)');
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
