import { it, expect } from 'vitest';
import { choose, meetingTarget, type Worker } from '../../../src/kernel/operations/dispatch.js';
import { RunQueue } from '../../../src/modules/meeting-notes/runs/runQueue.js';
const laptop: Worker = {
  worker: 'laptop-worker',
  free: 2,
  features: ['meeting', 'review', 'excerpt', 'document', 'writing', 'art'],
};
const cloud: Worker = {
  worker: 'volcano-beijing',
  free: 1,
  features: ['document', 'writing', 'art', 'meeting', 'review', 'excerpt'],
};
it('keeps raw and private tasks on laptop even with bad capability flags', () => {
  for (const task of ['meeting', 'review', 'excerpt'] as const) {
    expect(choose(task, [cloud, laptop])).toBe(laptop.worker);
    expect(choose(task, [cloud])).toBeNull();
  }
  expect(() => meetingTarget('volcano-beijing')).toThrow();
  expect(meetingTarget(null)).toBe(laptop.worker);
});
it('prefers Beijing for authorized public work, skips saturated, absent and unauthorized nodes', () => {
  for (const task of ['document', 'writing', 'art'] as const) {
    expect(choose(task, [laptop, cloud])).toBe(cloud.worker);
    expect(choose(task, [laptop, { ...cloud, free: 0 }])).toBe(laptop.worker);
    expect(
      choose(task, [
        { ...laptop, free: 0 },
        { ...cloud, features: [] },
      ]),
    ).toBeNull();
  }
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
import {
  enrichmentAuthorized,
  publicEnrichmentDigest,
} from '../../../src/modules/content-library/sources/archive/publicDispatch.js';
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
      { ...laptop, features: ['enrich'] },
      { ...cloud, features: ['enrich'] },
    ]),
  ).toBe(cloud.worker);
});
