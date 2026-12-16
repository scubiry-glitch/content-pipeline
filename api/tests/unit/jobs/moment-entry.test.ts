import { hostname, tmpdir } from 'node:os';
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jobsFor } from '../../../src/jobs/registry.js';
import { standaloneMode, momentWorkerEnabled } from '../../../src/config/momentWorker.js';
import { startMomentProcess } from '../../../src/scripts/moment-worker.js';

const stubs = vi.hoisted(() => ({
  pool: vi.fn(), getWorkerId: vi.fn(), worker: vi.fn(),
  stop: vi.fn(), end: vi.fn(), query: vi.fn(), release: vi.fn(),
}));
vi.mock('pg', () => ({ default: { Pool: stubs.pool } }));
vi.mock('../../../src/modules/run-routing/index.js', () => ({ getWorkerId: stubs.getWorkerId }));
vi.mock('../../../src/modules/content-library/moments/worker.js', () => ({ startMomentWorker: stubs.worker }));

const env = { MOMENTS_ENABLED: 'true', WORKER_ID: 'volcano-beijing', MOMENTS_WORKER_HOST: hostname() };
const url = 'postgresql://worker:mock@127.0.0.1:15432/sandbox';
const ws = '57445c8d-f146-4417-b7a8-bd8b56dfb3ad';
const log = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  stubs.getWorkerId.mockReturnValue('volcano-beijing');
  stubs.pool.mockImplementation(() => ({
    on:vi.fn(), end:stubs.end, query:stubs.query,
    connect: async () => ({ query:stubs.query, release:stubs.release }),
  }));
  stubs.query.mockResolvedValue({rows:[]});
  stubs.worker.mockReturnValue({stop:stubs.stop});
});
afterEach(() => vi.useRealTimers());

describe('小笺独立入口', () => {
  it('空配置关闭，主机和身份必须分别匹配，支持笔记本与本机备援绑定', () => {
    expect(momentWorkerEnabled({})).toBeNull();
    expect(momentWorkerEnabled(env)).toBe(true);
    expect(momentWorkerEnabled({...env,WORKER_ID:'laptop-worker'})).toBe(true);
    expect(momentWorkerEnabled({...env,WORKER_ID:'local-mac'})).toBe(true);
    expect(momentWorkerEnabled({WORKER_ID:'local-mac'})).toBeNull();
    expect(momentWorkerEnabled({...env,WORKER_ID:'unknown-node'})).not.toBe(true);
    expect(momentWorkerEnabled({...env,MOMENTS_WORKER_HOST:'other'})).not.toBe(true);
    expect(jobsFor('moments','schedulers').map(j=>j.id)).toEqual(['source-moments']);
    expect(jobsFor('moments','consumers')).toEqual([]);
  });
  it('身份冲突、主机不符或未启用时不连接数据库', async () => {
    for (const extra of [{WORKER_ID:'laptop-worker'},{MOMENTS_WORKER_HOST:''},{MOMENTS_ENABLED:'false'}]) {
      await expect(startMomentProcess({...env,...extra},log)).rejects.toThrow();
    }
    stubs.getWorkerId.mockReturnValue('other');
    await expect(startMomentProcess({...env,MOMENTS_DATABASE_URL:url},log)).rejects.toThrow();
    expect(stubs.pool).not.toHaveBeenCalled();
  });
  it('只认显式连接配置，无参数时不回落到其他服务的库，保持待命且能停止', async () => {
    vi.useFakeTimers();
    const task = await startMomentProcess({...env,DATABASE_URL:url,DB_HOST:'example.test'},log);
    expect(stubs.pool).not.toHaveBeenCalled();
    expect(stubs.worker).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    await task.stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(JSON.stringify(log.mock.calls)).not.toContain('mock');
  });
  it.each(['localhost', '127.0.0.1', '[::1]'])('仅允许回环连接 %s', host => {
    const connectionString = 'postgresql://worker:mock@' + host + ':15432/db';
    expect(standaloneMode({MOMENTS_DATABASE_URL:connectionString})).toEqual({kind:'database',connectionString});
  });
  it.each(['postgresql://worker:mock@elsewhere.test:15432/db','postgres://u:pw@127.0.0.1.example.test/db',
    url+'?host=elsewhere.test',url+'?%68ost=elsewhere.test',url+'?host=/tmp',url+'?port=3333',
    'postgresql:///test','postgresql://localhost/','bad url',
  ])('拒绝非本机、参数覆盖或无效连接 %s', value => {
    expect(()=>standaloneMode({MOMENTS_DATABASE_URL:value})).toThrow();
  });
  it('读取仅属当前用户的私有文件，拒绝可读组、符号链接与多重配置', () => {
    const dir = mkdtempSync(join(tmpdir(),'cp-moments-dsn-'));
    const path = join(dir,'dsn');
    const cfg={MOMENTS_DATABASE_URL_FILE:path};
    try {
      writeFileSync(path,url+'\n',{mode:0o600});
      expect(standaloneMode(cfg)).toEqual({kind:'database',connectionString:url});
      expect(()=>standaloneMode({...cfg,MOMENTS_DATABASE_URL:url})).toThrow();
      symlinkSync(path, join(dir,'link'));
      expect(()=>standaloneMode({MOMENTS_DATABASE_URL_FILE:join(dir,'link')})).toThrow();
      chmodSync(path,0o640);
      expect(()=>standaloneMode(cfg)).toThrow();
    } finally { rmSync(dir,{recursive:true,force:true}); }
  });
  it('独立入口仅连接指定库，工作区 SET LOCAL 限定事务，stop 先排空任务再关闭连接池', async () => {
    const task=await startMomentProcess({...env,MOMENTS_DATABASE_URL:url,DB_AUTO_MIGRATE:'true'},log);
    expect(stubs.pool).toHaveBeenCalledWith(expect.objectContaining({connectionString:url}));
    expect(stubs.worker).toHaveBeenCalledWith(expect.objectContaining({keepAlive:true}));
    expect(stubs.worker.mock.calls[0][0].env).not.toHaveProperty('MOMENTS_DATABASE_URL');
    expect(stubs.query).not.toHaveBeenCalled();
    const tx=stubs.worker.mock.calls[0][0].withWorkspaceTx;
    await expect(tx('not-uuid',async()=>null)).rejects.toThrow();
    await expect(tx(ws, async()=>42)).resolves.toBe(42);
    expect(stubs.query.mock.calls).toEqual([['BEGIN'],["SELECT set_config('app.workspace_id', $1, true)",[ws]],['COMMIT']]);
    await expect(tx(ws, async()=>{throw Error('fail');})).rejects.toThrow('fail');
    expect(stubs.query).toHaveBeenLastCalledWith('ROLLBACK');
    expect(stubs.release).toHaveBeenCalledTimes(2);
    await task.stop();
    await task.stop();
    expect(stubs.stop).toHaveBeenCalledOnce();
    expect(stubs.stop.mock.invocationCallOrder[0]).toBeLessThan(stubs.end.mock.invocationCallOrder[0]);
    expect(JSON.stringify(log.mock.calls)).not.toContain('mock');
  });
  it('执行器启动失败关闭连接池，脚本不加载 dotenv、server 或启动迁移', async () => {
    stubs.worker.mockImplementationOnce(()=>{throw Error('no startup');});
    await expect(startMomentProcess({...env,MOMENTS_DATABASE_URL:url},log)).rejects.toThrow('no startup');
    expect(stubs.end).toHaveBeenCalledOnce();
    const script=readFileSync('src/scripts/moment-worker.ts','utf8');
    expect(script).not.toMatch(/dotenv|server\.js|initDatabase|ensure\w+Schema/);
  });
});

it('北京单进程复用调度实例和独立信笺连接，信息图只启动一次',async()=>{
  const combined={...env,MN_WORKER_ONLY:'true',MOMENTS_DATABASE_URL:url,CONTENT_INFOGRAPHIC_WORKER_ENABLED:'true'};
  const jobs=jobsFor('worker','schedulers');
  expect(jobs.find(j=>j.id==='dispatch')!.enabled!(combined)).toBe(true);
  expect(jobs.find(j=>j.id==='remote-infographic-worker')!.enabled!(combined)).toBeNull();
  const dispatch={instance:'same'};
  const onClose=vi.fn();
  const job=jobs.find(j=>j.id==='source-moments')!;
  await job.start({dispatch,onClose} as unknown as Parameters<typeof job.start>[0],combined);
  expect(stubs.worker).toHaveBeenCalledOnce();
  expect(stubs.worker.mock.calls[0][0].dispatch).toBe(dispatch);
  expect(stubs.pool).toHaveBeenCalledWith(expect.objectContaining({connectionString:url}));
  await onClose.mock.calls[0][0]();
  expect(stubs.end).toHaveBeenCalledOnce();
});
