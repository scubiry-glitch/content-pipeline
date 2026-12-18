import { exchangeTargetId, parseKinds } from '../kernel/operations/exchangeRuntime.js';

export function coordinatorPlan(env: NodeJS.ProcessEnv) {
  const target = exchangeTargetId(env.WORKER_EXCHANGE_TARGET);
  const kinds = parseKinds(target,env.EXCHANGE_KINDS);
  const capacity = Number(env.MN_RUN_CONCURRENCY);
  if (env.WORKER_ID !== 'local-mac' || env.MN_WORKER_ONLY !== 'true' || env.MN_API_ONLY === 'true' ||
      !['127.0.0.1','localhost','::1'].includes(env.DB_HOST ?? '') || env.DATABASE_URL ||
      !Number.isSafeInteger(capacity) || capacity < 1 || capacity > (target === 'laptop-worker' ? 5 : 3)) {
    throw Error('invalid coordinator settings');
  }
  let content: NodeJS.ProcessEnv | undefined;
  if (kinds.some(k => k !== 'meeting')) {
    content = { WORKER_ID:target, ANTHROPIC_BASE_URL:env.ANTHROPIC_BASE_URL,
      CONTENT_INFOGRAPHIC_WORKER_ENABLED: String(kinds.includes('infographic')) };
    if (kinds.includes('art')) {
      content.MOMENTS_ART_APPROVAL = env.MOMENTS_ART_APPROVAL;
      content.MOMENTS_ART_CONFIRMED_BY = env.MOMENTS_ART_CONFIRMED_BY;
    }
    if (kinds.includes('enrich')) {
      content.PUBLIC_ENRICH_APPROVAL = env.PUBLIC_ENRICH_APPROVAL;
      content.PUBLIC_ENRICH_CONFIRMED_BY = env.PUBLIC_ENRICH_CONFIRMED_BY;
    }
  }
  return { target, kinds, content, capacity, meeting:kinds.includes('meeting') };
}

export function coordinatorLoop(
  online: () => boolean, registered: () => Promise<boolean>, recover: () => Promise<unknown>,
) {
  let current: Promise<void> | undefined;
  return () => current ??= (async () => {
    if (online() && await registered() && online()) await recover();
  })().finally(() => { current = undefined; });
}
