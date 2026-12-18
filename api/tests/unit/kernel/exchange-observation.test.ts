import { it, expect } from 'vitest';
import { observe } from '../../../src/scripts/exchangeObservation.js';
it('reports outages with stale dispatcher, clock age, partial registration, wrong capabilities and missing replies', () => {
  const now = Date.now();
  const status = {online:true, at:now, failures:0, exchangeBusy:false};
  const row = {worker:'volcano-beijing', age:15, registered:21, free:2, workspaces:21, expected:true};
  expect(observe(now,row,status).alerts).toEqual([]);
  expect(observe(now,row,null).alerts).toContain('missing-status');
  expect(observe(now,{...row, age:94,registered:19,expected:false},{...status, at:now-70000}).alerts)
    .toEqual(['registration','capabilities','dispatch-heartbeat','stale-peer']);
  expect(observe(now,row,{...status,online:false}).alerts).toEqual(['stale-peer']);
});
it('alerts on failed quality scans, but not on normal pauses or inactive quality support', () => {
  const now = Date.now();
  const row = {worker:'laptop-worker', age:5, registered:21, free:5, workspaces:21, expected:true};
  const status = {online:true, at:now, failures:0, exchangeBusy:false, qualityEnabled:true, qualityError:true};
  expect(observe(now,row,status).alerts).toEqual(['quality-scan']);
  expect(observe(now,row,{...status,qualityEnabled:false}).alerts).toEqual([]);
  expect(observe(now,row,{...status,qualityError:false}).alerts).toEqual([]);
});
