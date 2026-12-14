/**
 * Dispatch & worker runtime flags centralized under src/config/.
 */

export function isInfographicLocalOnly(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CONTENT_INFOGRAPHIC_LOCAL_ONLY === 'true';
}

export function infographicPollMs(env: NodeJS.ProcessEnv = process.env, explicit?: number): number {
  const raw = explicit ?? Number(env.CONTENT_INFOGRAPHIC_POLL_MS || 3000);
  if (!Number.isFinite(raw)) return 3000;
  return Math.max(1000, raw);
}

export function mnReaperIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.MN_REAPER_MS ?? 30_000);
  if (!Number.isFinite(raw)) return 30_000;
  return Math.max(5_000, raw);
}
