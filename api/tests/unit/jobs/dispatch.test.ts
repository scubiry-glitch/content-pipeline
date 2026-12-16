import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  beijing,
  choose,
  createDispatch,
  laptop,
  localMac,
  meetingTarget,
  type Worker,
} from '../../../src/kernel/operations/dispatch.js';
import {
  KNOWN_WORKERS,
  canFallbackClaimQueueItem,
  fallbackOrder,
  isRetryableError,
  markWorkerCooldown,
  retryBackoffMs,
} from '../../../src/kernel/operations/dispatchPolicy.js';
import { RunQueue } from '../../../src/modules/meeting-notes/runs/runQueue.js';
import {
  enrichmentAuthorized,
  publicEnrichmentDigest,
} from '../../../src/modules/content-library/sources/archive/publicDispatch.js';

const laptopWorker: Worker = {
  worker: laptop,
  free: 2,
  features: ['meeting', 'review', 'excerpt', 'document', 'writing', 'art', 'infographic'],
};
const localMacWorker: Worker = {
  worker: localMac,
  free: 2,
  features: ['meeting', 'ceo', 'review', 'excerpt', 'document', 'writing', 'art', 'infographic'],
};
const cloud: Worker = {
  worker: beijing,
  free: 1,
  features: ['document', 'writing', 'art', 'infographic', 'meeting', 'ceo', 'review', 'excerpt'],
};

describe('dispatch & fallback policy', () => {
  it('cloud-worker-14 可以注册派单心跳，未知节点仍被拒绝', () => {
    const query = (async () => ({ rows: [] })) as any;
    const tx = (async () => undefined) as any;
    expect(() => createDispatch({ worker: 'cloud-worker-14', query, tx, features: ['meeting'] })).not.toThrow();
    expect(() => createDispatch({ worker: 'huoshanpro', query, tx, features: ['meeting'] })).toThrow('未知执行节点');
  });

  it('KNOWN_WORKERS 与 dispatch_workers 的库约束一致（最新迁移已纳入启动清单）', () => {
    const read = (p: string) => readFileSync(new URL('../../../src/' + p, import.meta.url), 'utf8');
    expect(read('db/ensureKnowledgeSchema.ts')).toContain('045-worker-redundancy.sql');
    const sql = read('modules/content-library/migrations/045-worker-redundancy.sql');
    const allowed = [...(sql.match(/worker IN \(([^)]*)\)/)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
    expect(allowed).toEqual([...KNOWN_WORKERS].sort());
  });

  it('keeps raw and private tasks off volcano-beijing and allows local-mac fallback', () => {
    for (const task of ['meeting', 'review', 'excerpt'] as const) {
      // 12-15 起会议默认本机优先，审阅/摘录仍笔记本优先
      expect(choose(task, [cloud, laptopWorker, localMacWorker])).toBe(task === 'meeting' ? localMac : laptop);
      expect(choose(task, [cloud, localMacWorker])).toBe(localMac);
      expect(choose(task, [cloud, laptopWorker])).toBe(laptop);
      expect(choose(task, [cloud])).toBeNull();
    }
    expect(choose('ceo', [cloud, laptopWorker, localMacWorker])).toBe(localMac);
    expect(choose('ceo', [cloud])).toBeNull();
    expect(meetingTarget(beijing)).toBe(beijing);
    expect(meetingTarget(localMac)).toBe(localMac);
    expect(meetingTarget('cloud-worker-14')).toBe(beijing); // 12-14 用户放开：会议原文可派火山 14
    expect(() => meetingTarget('huoshanpro')).toThrow();
    expect(meetingTarget(null)).toBe(localMac);
  });

  it('orders public infographic/art as beijing -> local-mac -> laptop, document as local-mac -> beijing -> laptop, writing as beijing -> laptop -> local-mac', () => {
    for (const task of ['infographic', 'art'] as const) {
      expect(fallbackOrder(task)).toEqual([beijing, localMac, laptop]);
      expect(choose(task, [laptopWorker, localMacWorker, cloud])).toBe(beijing);
      expect(choose(task, [laptopWorker, localMacWorker, { ...cloud, free: 0 }])).toBe(localMac);
      expect(choose(task, [laptopWorker])).toBe(laptop);
    }
    expect(fallbackOrder('document')).toEqual([localMac, beijing, 'vm46', laptop]);
    expect(choose('document', [laptopWorker, cloud, localMacWorker])).toBe(localMac);
    expect(choose('document', [laptopWorker, cloud, { ...localMacWorker, free: 0 }])).toBe(beijing);
    expect(choose('document', [laptopWorker])).toBe(laptop);
    for (const task of ['writing'] as const) {
      expect(choose(task, [localMacWorker, laptopWorker, cloud])).toBe(beijing);
      expect(choose(task, [localMacWorker, laptopWorker, { ...cloud, free: 0 }])).toBe(laptop);
      expect(choose(task, [localMacWorker, { ...laptopWorker, free: 0 }])).toBe(localMac);
      expect(choose(task, [{ ...laptopWorker, free: 0 }, { ...cloud, features: [] }])).toBeNull();
    }
  });

  it('skips workers in failure cooldown until cooldown expires', () => {
    const now = 1_700_000_000_000;
    const failed = markWorkerCooldown({}, beijing, 1, now);
    expect(choose('infographic', [cloud, localMacWorker], { failedWorkers: failed, nowMs: now + 10_000 })).toBe(localMac);
    expect(choose('infographic', [cloud, localMacWorker], { failedWorkers: failed, nowMs: now + 130_000 })).toBe(beijing);
  });

  it('classifies retryable vs deterministic errors and computes backoff', () => {
    expect(isRetryableError('Bella 出图网关返回 HTTP 503')).toBe(true);
    expect(isRetryableError('HTTP 429 rate limited')).toBe(true);
    expect(isRetryableError('heartbeat-timeout')).toBe(true);
    expect(isRetryableError('EgressBlockedError: 商密未确认')).toBe(false);
    expect(isRetryableError('Bella 出图网关返回 HTTP 400')).toBe(false);
    expect(isRetryableError('cancelled')).toBe(false);
    expect(isRetryableError('limited')).toBe(false);

    expect(retryBackoffMs(1, true)).toBe(10_000);
    expect(retryBackoffMs(1, false)).toBe(30_000);
    expect(retryBackoffMs(2, false)).toBe(60_000);
    expect(retryBackoffMs(5, false)).toBe(300_000);
  });

  it('canFallbackClaimQueueItem protects online busy meetings from stealing, fails over on offline/cooldown', () => {
    // MacBook online & full (free=0): local-mac must NOT steal meeting
    expect(
      canFallbackClaimQueueItem({
        task: 'meeting',
        workerId: localMac,
        preferredWorker: laptop,
        liveWorkers: [{ ...laptopWorker, free: 0 }, localMacWorker],
        queuedAgeMs: 120_000,
      }).allowed,
    ).toBe(false);

    // MacBook offline: local-mac takes over
    expect(
      canFallbackClaimQueueItem({
        task: 'meeting',
        workerId: localMac,
        preferredWorker: laptop,
        liveWorkers: [localMacWorker],
        queuedAgeMs: 5_000,
      }),
    ).toEqual({ allowed: true, failover: true, reason: 'preferred-offline' });

    // MacBook cooling down: local-mac takes over even if MacBook heartbeat is alive
    const now = 1_700_000_000_000;
    expect(
      canFallbackClaimQueueItem({
        task: 'meeting',
        workerId: localMac,
        preferredWorker: laptop,
        liveWorkers: [laptopWorker, localMacWorker],
        failedWorkers: markWorkerCooldown({}, laptop, 1, now),
        queuedAgeMs: 5_000,
        nowMs: now + 1000,
      }),
    ).toEqual({ allowed: true, failover: true, reason: 'preferred-cooldown' });

    // Beijing is NEVER allowed to claim meeting even if everyone else is offline
    expect(
      canFallbackClaimQueueItem({
        task: 'meeting',
        workerId: beijing,
        preferredWorker: laptop,
        liveWorkers: [cloud],
        queuedAgeMs: 300_000,
      }).allowed,
    ).toBe(false);

    // Infographic fails over on busy after 60s
    expect(
      canFallbackClaimQueueItem({
        task: 'infographic',
        workerId: localMac,
        preferredWorker: beijing,
        liveWorkers: [{ ...cloud, free: 0 }, localMacWorker, laptopWorker],
        queuedAgeMs: 65_000,
        allowBusyFallbackAfterMs: 60_000,
      }),
    ).toEqual({ allowed: true, failover: true, reason: 'preferred-busy' });
    // Laptop yields to higher-priority local-mac when both are online
    expect(
      canFallbackClaimQueueItem({
        task: 'infographic',
        workerId: laptop,
        preferredWorker: beijing,
        liveWorkers: [{ ...cloud, free: 0 }, localMacWorker, laptopWorker],
        queuedAgeMs: 65_000,
        allowBusyFallbackAfterMs: 60_000,
      }).allowed,
    ).toBe(false);
  });

  it('reserves spare capacity and yields the next slot to meetings', async () => {
    const q = new RunQueue(1);
    let ran = false;
    q.start(async () => {
      ran = true;
    });
    const release = q.reserveBackground()!;
    q.enqueue({ id: 'a', payload: {}, enqueuedAt: 0 });
    expect(q.reserveBackground()).toBeNull();
    expect(ran).toBe(false);
    release();
    release();
    await new Promise((resolve) => setImmediate(resolve));
    expect(ran).toBe(true);
    expect(q.stats().running).toBe(0);
  });

  it('requires independent public knowledge authorization even with letter approval', () => {
    const writer = {
      model: 'glm-5.3-flash',
      destination: 'https://bella-openapi.ke.com/v1/messages',
      write: async () => '',
    };
    expect(enrichmentAuthorized({ MOMENTS_WRITING_APPROVAL: 'approved' }, writer)).toBe(false);
    const env = { PUBLIC_ENRICH_APPROVAL: publicEnrichmentDigest, PUBLIC_ENRICH_CONFIRMED_BY: 'owner' };
    expect(enrichmentAuthorized(env, writer)).toBe(true);
    expect(enrichmentAuthorized(env, { ...writer, destination: 'elsewhere' })).toBe(false);
    expect(
      choose('enrich', [
        { ...laptopWorker, features: ['enrich'] },
        { ...cloud, features: ['enrich'] },
      ]),
    ).toBe(cloud.worker);
  });
});

import { enrichmentReport, summarizeEnrichment } from '../../../src/modules/content-library/sources/archive/publicDispatch.js';

it('公开分析只允许北京主跑和 Mini 备援', () => {
  expect(fallbackOrder('enrich')).toEqual([beijing,localMac]);
  expect(choose('enrich',[{...laptopWorker,features:['enrich']}])).toBeNull();
  expect(choose('enrich',[{...localMacWorker,features:['enrich']}])).toBe(localMac);
});
it('分工作区告警且不把新增入队算作实际完成', async () => {
  const row={pending:2, overdue:1, failed:0, completed:3, workers:[]};
  const report=await enrichmentReport({query:async(sql,params)=>{
    expect(sql).toContain('w.workspace_id=$1');
    expect(sql).toContain('q.workspace_id=$1');
    expect(params).toEqual(['ws']);
    return {rows:[row]};
  }},'ws');
  const stats=summarizeEnrichment([report,{...row,pending:0,overdue:0,workers:[beijing]}]);
  expect(stats.alerts).toEqual(['no_consumer','overdue']);
  expect(stats.completedLast24h).toBe(6);
  expect(summarizeEnrichment([{...row,pending:0,overdue:0}]).alerts).toEqual([]);
});
