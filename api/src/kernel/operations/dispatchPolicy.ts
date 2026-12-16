/**
 * Unified worker eligibility, retry backoff, per-worker cooldown, and failover policy.
 * Pure TypeScript with zero DB or module imports (safe for kernel/ and Beijing worker bundle).
 */

export const laptop = 'laptop-worker';
export const beijing = 'volcano-beijing';
export const localMac = 'local-mac';
// Legacy explicit meeting target. New requests use the unified Beijing identity.
export const cloudWorker14 = 'cloud-worker-14';
export const KNOWN_WORKERS = [beijing, laptop, localMac, cloudWorker14, 'vm46'] as const;
const MEETING_NODES: string[] = [laptop, localMac, cloudWorker14, beijing];
export const HEARTBEAT_TTL_SECONDS = 90;

export type Feature =
  | 'meeting'
  | 'ceo'
  | 'review'
  | 'enrich'
  | 'excerpt'
  | 'document'
  | 'writing'
  | 'art'
  | 'infographic';

export type DispatchTask = Exclude<Feature, 'meeting' | 'ceo'>;

export type Worker = {
  worker: string;
  free: number;
  features: string[];
};

export type FailedWorkersMap = Record<string, string>;

const PRIVATE_TASKS = new Set<Feature>(['ceo', 'review', 'excerpt']);

const NON_RETRYABLE_PATTERNS: readonly RegExp[] = [
  /\b(?:cancelled|canceled|aborted by user)\b/i,
  /EgressBlockedError|外发未通过|商密|目标节点不接受|未获确认|工作区格式无效|画意未获确认/,
  /\b(?:invalid input|validation|unauthorized|forbidden)\b/i,
  /\bHTTP\s*40[0134]\b/i,
  /\bnot found\b/i,
  /\b(?:denied|disabled)\b/i,
  /^(?:limited|quota_limited|daily_limit)$/i,
];

/** Beijing meeting claims require an explicit target below. */
export function isWorkerEligibleForTask(worker: string, task: Feature): boolean {
  if (!(KNOWN_WORKERS as readonly string[]).includes(worker)) return false;
  if (task === 'enrich') return worker === beijing || worker === localMac;
  if (worker === 'vm46') return task === 'document';
  if (worker === cloudWorker14) return task === 'meeting' || task === 'infographic';
  if (worker === beijing && PRIVATE_TASKS.has(task)) return false;
  return true;
}


/** Validate explicit workerHint for single-meeting tasks. Only nodes the user has approved for meeting text. */
export function meetingTarget(hint: string | null | undefined): string {
  const trimmed = hint?.trim();
  if (trimmed && !MEETING_NODES.includes(trimmed)) {
    throw Error('该节点不能领取会议任务');
  }
  // 12-15 路由评估：本机 3/3 成功约 2 分钟，笔记本/14 走跨境隧道连库常超时，未指定节点的会议默认改由本机跑。
  return trimmed === cloudWorker14 ? beijing : trimmed || localMac;
}

/** Ordered worker preference chain per task, preserving optional eligible preferred override. */
export function fallbackOrder(task: Feature, preferred?: string | null): string[] {
  let defaults: string[];
  if (task === 'review' || task === 'excerpt') {
    defaults = [laptop, localMac];
  } else if (task === 'meeting' || task === 'ceo') {
    defaults = [localMac, laptop];
  } else if (task === 'infographic' || task === 'art') {
    defaults = [beijing, localMac, laptop];
  } else if (task === 'enrich') {
    defaults = [beijing, localMac];
  } else if (task === 'document') {
    // 公开文档选材是纯规则、不外发，数据库就在本机；火山经跨境隧道读正文太慢（12-14 一批 64 份要几分钟并堵住同隧道的其他查询）。
    defaults = [localMac, beijing, 'vm46', laptop];
  } else {
    defaults = [beijing, laptop, localMac];
  }
  const pref = preferred?.trim();
  if (!pref || !isWorkerEligibleForTask(pref, task)) {
    return defaults;
  }
  return [pref, ...defaults.filter((w) => w !== pref)];
}

export function parseFailedWorkers(raw: unknown): FailedWorkersMap {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const out: FailedWorkersMap = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (typeof v === 'string' && Number.isFinite(Date.parse(v))) {
      out[k] = v;
    }
  }
  return out;
}

export function pruneFailedWorkers(raw: unknown, nowMs = Date.now()): FailedWorkersMap {
  const parsed = parseFailedWorkers(raw);
  const out: FailedWorkersMap = {};
  for (const [worker, iso] of Object.entries(parsed)) {
    if (Date.parse(iso) > nowMs) {
      out[worker] = iso;
    }
  }
  return out;
}

export function isWorkerCoolingDown(raw: unknown, worker: string, nowMs = Date.now()): boolean {
  const pruned = pruneFailedWorkers(raw, nowMs);
  return pruned[worker] !== undefined;
}

export function markWorkerCooldown(
  raw: unknown,
  worker: string,
  attempt: number,
  nowMs = Date.now(),
): FailedWorkersMap {
  const pruned = pruneFailedWorkers(raw, nowMs);
  const cooldownMs = Math.min(10 * 60_000, 120_000 * Math.max(1, attempt));
  pruned[worker] = new Date(nowMs + cooldownMs).toISOString();
  return pruned;
}

export function isRetryableError(message: string | null | undefined): boolean {
  const text = (message ?? '').trim();
  if (!text) return true;
  if (/unknown axis:|无 (?:ceo_directors|ceo_stakeholders|draft brief)|无战略线|先跑 compass-stars/i.test(text)) return false;
  if (/\bHTTP\s*(?:429|5\d\d)\b/i.test(text) || /rate[- ]?limit/i.test(text)) {
    return true;
  }
  return !NON_RETRYABLE_PATTERNS.some((re) => re.test(text));
}

export function retryBackoffMs(attempt: number, hasFallbackWorker: boolean): number {
  if (hasFallbackWorker) return 10_000;
  return Math.min(300_000, 30_000 * Math.pow(2, Math.max(0, attempt - 1)));
}

export function choose(
  task: Feature,
  live: Worker[],
  opts?: {
    preferred?: string | null;
    failedWorkers?: unknown;
    nowMs?: number;
    requireFree?: boolean;
  },
): string | null {
  const nowMs = opts?.nowMs ?? Date.now();
  const requireFree = opts?.requireFree !== false;
  const prunedFailed = pruneFailedWorkers(opts?.failedWorkers, nowMs);
  const eligible = (w: Worker) =>
    isWorkerEligibleForTask(w.worker, task) &&
    w.features.includes(task) &&
    prunedFailed[w.worker] === undefined &&
    (!requireFree || w.free > 0);
  return fallbackOrder(task, opts?.preferred).find((id) => live.some((w) => w.worker === id && eligible(w))) ?? null;
}

export type RouteMode = 'auto' | 'preferred' | 'locked';
export function meetingRoute(mode: unknown, hint?: string | null): RouteMode {
  if (mode == null) return hint?.trim() ? 'preferred' : 'auto';
  if (mode === 'auto' && !hint?.trim()) return mode;
  if ((mode === 'preferred' || mode === 'locked') && hint?.trim()) return mode;
  throw Error('自动模式不指定节点，优先或锁定模式需指定节点');
}

export function canFallbackClaimQueueItem(params: {
  task: Feature;
  workerId: string;
  preferredWorker: string | null | undefined;
  liveWorkers: Worker[];
  failedWorkers?: unknown;
  queuedAgeMs: number;
  routeMode?: RouteMode;
  allowBusyFallbackAfterMs?: number;
  offlineGraceMs?: number;
  nowMs?: number;
}): { allowed: boolean; failover: boolean; reason?: string } {
  const { task, workerId, liveWorkers, queuedAgeMs } = params;
  if (!isWorkerEligibleForTask(workerId, task)) {
    return { allowed: false, failover: false, reason: 'privacy-blocked' };
  }

  const nowMs = params.nowMs ?? Date.now();
  const offlineGraceMs = params.offlineGraceMs ?? HEARTBEAT_TTL_SECONDS * 1000;
  const hint = params.preferredWorker?.trim() || null;
  const unified = workerId === beijing || liveWorkers.some(w => w.worker === beijing && w.features.includes(task));
  const preferred = hint === cloudWorker14 && unified ? beijing : hint;
  const prunedFailed = pruneFailedWorkers(params.failedWorkers, nowMs);

  if (unified && prunedFailed[cloudWorker14] && !prunedFailed[beijing])
    prunedFailed[beijing] = prunedFailed[cloudWorker14];
  if ((workerId === beijing || workerId === cloudWorker14) && task === 'meeting' && (preferred !== workerId || params.routeMode === 'auto'))
    return {allowed:false,failover:false,reason:'explicit-cloud-only'};
  if (params.routeMode === 'locked')
    return {allowed: preferred === workerId, failover:false, reason:'locked'};
  if (params.routeMode === 'auto' || (!preferred && (task === 'ceo' || task === 'meeting' || task === 'infographic'))) {
    const winner = choose(task, liveWorkers, {failedWorkers: prunedFailed, nowMs});
    const primary = fallbackOrder(task)[0];
    return {allowed: winner === workerId, failover: winner === workerId && workerId !== primary, reason:'auto'};
  }

  // If this worker is cooling down and a healthy eligible live peer exists, yield to the peer.
  if (prunedFailed[workerId] !== undefined) {
    const healthyPeer = liveWorkers.some(
      (w) =>
        w.worker !== workerId &&
        isWorkerEligibleForTask(w.worker, task) &&
        w.features.includes(task) &&
        prunedFailed[w.worker] === undefined,
    );
    if (healthyPeer) {
      return { allowed: false, failover: false, reason: 'worker-cooling-down' };
    }
  }

  if (!preferred || preferred === workerId) {
    return { allowed: true, failover: false };
  }

  const preferredEligible = isWorkerEligibleForTask(preferred, task);
  const preferredLive = preferredEligible
    ? liveWorkers.find((w) => w.worker === preferred && w.features.includes(task))
    : undefined;
  const preferredCoolingDown = prunedFailed[preferred] !== undefined;

  if (preferredLive && !preferredCoolingDown) {
    const delay = params.allowBusyFallbackAfterMs ?? (params.routeMode === 'preferred' ? 0 : undefined);
    const busyFallback =
      delay != null &&
      preferredLive.free <= 0 &&
      queuedAgeMs >= delay;
    if (!busyFallback) {
      return { allowed: false, failover: false, reason: 'preferred-online' };
    }
    const candidates = liveWorkers.filter((w) => w.worker !== preferred);
    const winner = choose(task, candidates, {
      preferred,
      failedWorkers: prunedFailed,
      nowMs,
      requireFree: true,
    });
    if (winner !== null && winner !== workerId) {
      return { allowed: false, failover: false, reason: 'higher-priority-fallback' };
    }
    if (winner === null && candidates.some((w) => w.worker === workerId)) {
      return { allowed: false, failover: false, reason: 'fallback-no-free-capacity' };
    }
    return { allowed: true, failover: true, reason: 'preferred-busy' };
  }

  // Preferred is offline, incompatible with the task, or cooling down.
  if (!preferredCoolingDown && preferredEligible && liveWorkers.length === 0 && queuedAgeMs < offlineGraceMs) {
    return { allowed: false, failover: false, reason: 'offline-grace-window' };
  }

  const winner = choose(task, liveWorkers, {
    preferred,
    failedWorkers: prunedFailed,
    nowMs,
    requireFree: false,
  });
  if (winner !== null && winner !== workerId) {
    return { allowed: false, failover: false, reason: 'higher-priority-fallback' };
  }
  if (winner === null && !preferredCoolingDown && preferredEligible && queuedAgeMs < offlineGraceMs) {
    return { allowed: false, failover: false, reason: 'offline-grace-window' };
  }

  return {
    allowed: true,
    failover: true,
    reason: preferredCoolingDown ? 'preferred-cooldown' : 'preferred-offline',
  };
}
