import { afterEach, expect, it, vi } from 'vitest';
import { asCommit, bundledCommit } from '../../../src/config/workerVersion.js';
import { commitFromSource, releaseCommit, runtimeCommit, buildLabel } from '../../../src/kernel/operations/workerVersion.js';
import { createDispatch } from '../../../src/kernel/operations/dispatch.js';

const a = 'a'.repeat(40), b = 'b'.repeat(40);
afterEach(() => vi.restoreAllMocks());

it('does not label an older, dirty or unversioned executable as current', () => {
  expect(asCommit(a)).toBe(a);
  for (const bad of [null,'HEAD','g1.1',a+'\n','unknown',a.slice(1),a.toUpperCase(),'0'.repeat(40),1]) {
    expect(asCommit(bad)).toBe('unknown');
  }
  expect(bundledCommit).toBe('unknown');
  expect(commitFromSource(() => a, () => true)).toBe(a);
  expect(commitFromSource(() => a, () => false)).toBe('unknown');
  expect(commitFromSource(vi.fn().mockReturnValueOnce(a).mockReturnValue(b), () => true)).toBe('unknown');
  expect(commitFromSource(() => {throw Error('git unavailable');}, () => true)).toBe('unknown');
  expect(releaseCommit({commit:a, digest:b}, () => 'mismatch')).toBe('unknown');
  expect(releaseCommit({commit:a, digest:b.repeat(2).slice(0,64)}, () => 'b'.repeat(64))).toBe(a);
  expect(releaseCommit(null, () => a)).toBe('unknown');
});

it('combines a stable host commit with only recognized current peer versions', () => {
  expect(buildLabel(a)).toBe(a);
  expect(buildLabel(a,()=>b)).toBe(a+'/'+b);
  expect(buildLabel(a,()=>'<invalid>')).toBe(a+'/unknown');
  expect(buildLabel(a,()=>{throw Error('offline')})).toBe(a+'/unknown');
  expect(runtimeCommit()).toBe(runtimeCommit());
});

it('refreshes the peer version on both bulk and per-workspace heartbeats without changing the host version', async () => {
  const values:string[]=[];
  const query = vi.fn(async (sql:string,args?:any[]) => {
    if (sql.includes('to_regclass')) return {rows:[{ready:true}]};
    if (sql.includes('FROM workspaces')) return {rows:[{id:'ws'}]};
    if (sql.includes('UPDATE dispatch_workers') || sql.includes('INSERT INTO dispatch_workers')) values.push(args![7]);
    return {rows:[]};
  });
  let peer='unknown';
  const d=createDispatch({worker:'vm46',features:['document'],query,build:a,peerCommit:()=>peer,
    tx:async (_ws,run)=>run({query})});
  try {
    await d.tick();peer=b;await d.tick();
    expect(values).toEqual([a+'/unknown',a+'/unknown',a+'/'+b,a+'/'+b]);
  } finally { await d.stop(); }
});
