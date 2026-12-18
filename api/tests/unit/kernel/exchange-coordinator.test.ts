import { it, vi, expect } from 'vitest';
import { coordinatorPlan, coordinatorLoop } from '../../../src/scripts/computeCoordinator.js';
const env = {
  WORKER_ID:'local-mac', MN_WORKER_ONLY:'true', DB_HOST:'127.0.0.1',
  WORKER_EXCHANGE_TARGET:'volcano-beijing', EXCHANGE_KINDS:'enrich',
  MOMENTS_ART_APPROVAL:'unused', PUBLIC_ENRICH_APPROVAL:'previous', MN_RUN_CONCURRENCY:'3',
};
it('applies the minimum approved stages, preserving Mini identity', () => {
  const plan = coordinatorPlan(env);
  expect(plan.content?.MOMENTS_ART_APPROVAL).toBeUndefined();
  expect(plan.content?.CONTENT_INFOGRAPHIC_WORKER_ENABLED).toBe('false');
  expect(plan.content?.PUBLIC_ENRICH_APPROVAL).toBe('previous');
  expect(plan.meeting).toBe(false);
  expect(plan.content?.WORKER_ID).toBe('volcano-beijing');
  expect(env.WORKER_ID).toBe('local-mac');
  expect(coordinatorPlan({...env, EXCHANGE_KINDS:'meeting',WORKER_EXCHANGE_TARGET:'laptop-worker'}).content).toBeUndefined();
  for (const override of [{WORKER_ID:'laptop-worker'},{DB_HOST:'example.test'},{MN_WORKER_ONLY:'false'},
    {DATABASE_URL:'postgres://example.test'},{MN_RUN_CONCURRENCY:'99'}]) expect(() => coordinatorPlan({...env,...override})).toThrow();
});
it('stops admission on loss of registration or heartbeat, serializes recovery', async () => {
  let healthy = false, registered = false;
  const run = vi.fn(async () => {});
  const poll = coordinatorLoop(() => healthy, async () => registered,run);
  await poll();
  healthy = true;
  await poll();
  expect(run).not.toHaveBeenCalled();
  registered = true;
  await Promise.all([poll(),poll(),poll()]);
  expect(run).toHaveBeenCalledTimes(1);
  healthy = false;
  await poll();
  expect(run).toHaveBeenCalledTimes(1);
});
