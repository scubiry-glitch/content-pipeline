/** ADR-007 G5.1：定时任务注册表与节点开关 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { jobsFor, roleFromEnv, startJobs, type JobContext, type JobDef } from '../../../src/jobs/registry.js';

const ids = (jobs: JobDef[]) => jobs.map((j) => j.id);

describe('两种进程的任务清单', () => {
  it('api 进程包含 dispatch、备援信息图消费及可选小笺与全部业务定时任务', () => {
    expect(ids(jobsFor('api', 'consumers'))).toEqual(['workspace-meeting-push', 'outbox-doc-ingested']);
    expect(ids(jobsFor('api', 'schedulers'))).toEqual([
      'dispatch', 'remote-infographic-worker', 'source-moments',
      'hot-score', 'rss-ai', 'assets-ai', 'meeting-note-ingest', 'content-library',
      'content-self-heal', 'discussion-analysis', 'pipeline-qc', 'storyline-reorg', 'meeting-notes-module', 'ceo',
    ]);
  });

  it('worker 进程：节点调度、远程信息图与单独启用的时刻任务，不重复跑 API 任务', () => {
    expect(ids(jobsFor('worker', 'consumers'))).toEqual([]);
    expect(ids(jobsFor('worker', 'schedulers'))).toEqual(['dispatch', 'remote-infographic-worker', 'source-moments']);

    const momentJob = jobsFor('worker', 'schedulers').find((j) => j.id === 'source-moments')!;
    expect(momentJob.enabled!({ WORKER_ID: 'laptop-worker' })).toBeNull();
    expect(momentJob.enabled!({ MOMENTS_ENABLED: 'true', WORKER_ID: 'laptop-worker', MOMENTS_WORKER_HOST: 'different-host' })).not.toBe(true);
    expect(momentJob.failure).toBe('warn');

    const dispatchJob = jobsFor('worker', 'schedulers').find((j) => j.id === 'dispatch')!;
    expect(dispatchJob.enabled!({ WORKER_ID: 'laptop-worker' })).toBe(true);
    expect(dispatchJob.enabled!({ WORKER_ID: 'local-mac' })).toBe(true);
    expect(dispatchJob.enabled!({ WORKER_ID: 'local-mac', DISPATCH_DISABLED: 'true' })).toBeNull();

    const infoJob = jobsFor('worker', 'schedulers').find((j) => j.id === 'remote-infographic-worker')!;
    expect(typeof infoJob.enabled!({ WORKER_ID: 'laptop-worker' })).toBe('string');
    expect(infoJob.enabled!({ WORKER_ID: 'laptop-worker', CONTENT_INFOGRAPHIC_WORKER_ENABLED: 'true' })).toBe(true);
    expect(infoJob.enabled!({ WORKER_ID: 'local-mac' })).toBe(true);
    expect(typeof infoJob.enabled!({ WORKER_ID: 'local-mac', CONTENT_INFOGRAPHIC_WORKER_ENABLED: 'false' })).toBe('string');
  });

  it('角色由 MN_WORKER_ONLY 决定', () => {
    expect(roleFromEnv({ MN_WORKER_ONLY: 'true' })).toBe('worker');
    expect(roleFromEnv({})).toBe('api');
  });

  it('错峰与失败策略保持原样', () => {
    const api = jobsFor('api', 'schedulers');
    expect(ids(api.filter((j) => j.stagger))).toEqual(['hot-score', 'rss-ai', 'assets-ai', 'meeting-note-ingest']);
    expect(ids(api.filter((j) => j.failure === 'warn'))).toEqual([
      'dispatch', 'remote-infographic-worker', 'source-moments',
      'meeting-note-ingest', 'pipeline-qc', 'storyline-reorg', 'meeting-notes-module', 'ceo',
    ]);
  });

  it('故事线重整默认开启，STORYLINE_REORG_DAILY=0 关闭并说明原因', () => {
    const reorg = jobsFor('api', 'schedulers').find((j) => j.id === 'storyline-reorg')!;
    expect(reorg.enabled!({})).toBe(true);
    expect(reorg.enabled!({ STORYLINE_REORG_DAILY: '0' })).toMatch(/STORYLINE_REORG_DAILY=0/);
  });

  it('rss-ai / assets-ai 默认关闭并打印原文案', () => {
    const [rss, assets] = ['rss-ai', 'assets-ai'].map((id) => jobsFor('api', 'schedulers').find((j) => j.id === id)!);
    expect(rss.enabled!({})).toMatch(/RSS_AI_SCHEDULER_ENABLED=true/);
    expect(assets.enabled!({ ASSETS_AI_SCHEDULER_ENABLED: 'true' })).toBe(true);
  });
});

describe('startJobs 策略', () => {
  const ctx = {} as JobContext;
  const job = (id: string, extra: Partial<JobDef> = {}): JobDef => ({
    id, runsIn: ['api'], phase: 'schedulers', failure: 'fatal', start: async () => `${id} started`, ...extra,
  });

  it('未启用：打印原因、不启动、不错峰；warn 失败继续；stagger 失败也等', async () => {
    const logs: string[] = [];
    const sleeps: number[] = [];
    const started = await startJobs('api', 'schedulers', ctx, {
      jobs: [
        job('off', { enabled: () => 'off disabled', stagger: true }),
        job('flaky', { failure: 'warn', warnPrefix: 'flaky 失败:', stagger: true, start: async () => { throw new Error('boom'); } }),
        job('ok'),
        job('worker-only', { runsIn: ['worker'] }),
      ],
      staggerMs: 15, sleep: async (ms) => { sleeps.push(ms); },
      log: { log: (m: string) => logs.push(m), warn: (...a: unknown[]) => logs.push(a.join(' ')) },
    });
    expect(started).toEqual(['ok']);
    expect(logs).toEqual(['off disabled', 'flaky 失败: boom', 'ok started']);
    expect(sleeps).toEqual([15]);
  });

  it('fatal 失败向上抛（server.ts 外层 process.exit）', async () => {
    await expect(startJobs('api', 'schedulers', ctx, { jobs: [job('x', { start: async () => { throw new Error('fatal'); } })] }))
      .rejects.toThrow('fatal');
  });
});

describe('server.ts 不再自己起定时任务', () => {
  const server = readFileSync(join(__dirname, '../../../src/server.ts'), 'utf8');
  it('不直接调用 scheduler / outbox 订阅，不按 workerOnly 分支起任务', () => {
    expect(server).not.toMatch(/start\w*Scheduler\(|\.startScheduler\(|aiScheduler|assetsAIScheduler|subscribe\(createPool|startRemoteInfographicWorker/);
    expect(server).not.toMatch(/if \(workerOnly\) \{[\s\S]{0,400}return;/);
  });
});
