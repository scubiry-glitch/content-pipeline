import { PassThrough } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';

const {commit, exec, tick, dispatch} = vi.hoisted(() => ({
  commit:'c'.repeat(40), exec:vi.fn(), tick:vi.fn(), dispatch:vi.fn(),
}));
vi.mock('../../../src/config/workerVersion.js', async original => ({
  ...await original<object>(), bundledCommit:commit,
}));
vi.mock('dotenv/config', () => ({}));
vi.mock('node:child_process', () => ({execFile:exec}));
vi.mock('../../../src/db/connection.js', () => ({query:async () => ({rows:[]})}));
vi.mock('../../../src/kernel/workspace/index.js', () => ({withWorkspaceTx:vi.fn()}));
vi.mock('../../../src/kernel/operations/dispatch.js', () => ({createDispatch:dispatch}));
vi.mock('../../../src/modules/content-library/moments/worker.js', () => ({runMomentBatch:vi.fn()}));
vi.mock('../../../src/modules/content-library/moments/publicStandby.js', () => ({publicDrafts:vi.fn()}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetModules();
});

it.each([
  {args:[], input:'[]', output:[]},
  {args:['--version-probe'], input:'[]', output:{commit}},
  {args:['--version-probe'], input:'[[]]', output:[null]},
])('vm46 answers version requests only for explicit empty probes $args $input', async ({args,input,output}) => {
  const stdin = new PassThrough();
  const write = vi.fn();
  vi.stubGlobal('process', Object.create(process, {
    stdin:{value:stdin}, stdout:{value:{write}}, argv:{value:['node','public.cjs',...args]},
  }));
  await import('../../../src/scripts/vm46-public.js');
  stdin.emit('data',input);
  stdin.emit('end');
  expect(write).toHaveBeenCalledWith(JSON.stringify(output));
});

it('registers the live vm46 commit and accepts legacy [] without carrying over a stale version', async () => {
  vi.useFakeTimers();
  dispatch.mockReturnValue({tick});
  const payload = vi.fn();
  let reply: unknown = {commit};
  exec.mockImplementation((_bin,_args,_opts,done) => {
    done(null,JSON.stringify(reply));
    return {stdin:{on:vi.fn(),end:payload}};
  });
  await import('../../../src/scripts/vm46-bridge.js');
  const {online,peerCommit} = dispatch.mock.calls[0][0];
  expect(exec.mock.calls[0][1].join(' ')).toContain('--version-probe');
  expect(payload).toHaveBeenCalledWith('[]');
  expect(online()).toBe(true);
  expect(peerCommit()).toBe(commit);
  vi.setSystemTime(Date.now()+35_000);
  expect(peerCommit()).toBe('unknown');
  reply = [];
  await vi.advanceTimersByTimeAsync(25_000);
  expect(online()).toBe(true);
  expect(peerCommit()).toBe('unknown');
  reply = {commit:'invalid'};
  await vi.advanceTimersByTimeAsync(25_000);
  expect(online()).toBe(false);
  expect(tick).toHaveBeenCalledTimes(2);
});
