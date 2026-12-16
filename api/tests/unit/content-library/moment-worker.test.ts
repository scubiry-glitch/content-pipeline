import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostname } from 'node:os';
import { jobsFor } from '../../../src/jobs/registry.js';
import { generateMomentArt, momentArtDigest } from '../../../src/modules/content-library/moments/art.js';
import { runMomentBatch, startMomentWorker, type MomentTransaction } from '../../../src/modules/content-library/moments/worker.js';
import { loadMomentSources } from '../../../src/modules/content-library/moments/sources.js';
import { saveMoment } from '../../../src/modules/content-library/moments/repository.js';
import { displayedMomentQuotes, momentQuoteKey } from '../../../src/modules/content-library/moments/repository.js';

vi.mock('../../../src/modules/content-library/moments/sources.js', async () => ({
  ...(await vi.importActual('../../../src/modules/content-library/moments/sources.js')),
  loadMomentSources: vi.fn(),
}));
vi.mock('../../../src/modules/content-library/moments/repository.js', async () => ({
  ...(await vi.importActual('../../../src/modules/content-library/moments/repository.js')),
  saveMoment: vi.fn(), displayedMomentQuotes: vi.fn(async () => []),
}));

const ws = '310db9ab-bcb9-4519-b132-76dcb3683861';
const env = { MOMENTS_ENABLED: 'true', MOMENTS_CARD_ART_BACKFILL: 'false', MOMENTS_WORKER_HOST: hostname(), WORKER_ID: 'laptop-worker',
  MOMENTS_ART_APPROVAL: momentArtDigest, MOMENTS_ART_CONFIRMED_BY: 'owner', BELLA_API_KEY: 'mock',
  BELLA_DISABLE_CLAUDE_SETTINGS: 'true', CONTENT_INFOGRAPHIC_MODEL:'wrong-model', GEMINI_API_KEY:'must-not-use' };
const rows = (v: unknown) => ({rows: v ? [v] : []});
function fixture() {
  let inTx = false;
  const record: string[] = [];
  const db = {query:vi.fn(async (s:string, args?: unknown[]) => {
    if (s.includes('pg_try_advisory_xact_lock')) return rows({locked:true});
    if (s.includes('INSERT INTO cl_moment_art')) return rows({attempts:1});
    if (s.includes('kernel_egress_audit')) {record.push('gate');return rows({id:'audit'});}
    if (s.includes('UPDATE cl_moment_art')) record.push('save');
    return rows(null);
  })};
  const tx = async <T>(id:string, fn:(db:any)=>Promise<T>) => {
    expect(id).toBe(ws);
    inTx = true;
    const v = await fn(db);
    inTx = false;
    record.push('commit');
    return v;
  };
  const transport = vi.fn(async (_url: string, _req:RequestInit) => {
    expect(inTx).toBe(false);
    record.push('send');
    return Response.json({data:[{b64_json:'/9j/2Q=='}]});
  });
  vi.stubGlobal('fetch', transport);
  return {db,tx,transport,record};
}
afterEach(()=>{vi.clearAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});

describe('时刻任务',()=>{
  it('只在显式绑定的笔记本进程运行',()=>{
    const job = jobsFor('worker','schedulers').find(j=>j.id==='source-moments')!;
    expect(job.enabled!(env)).toBe(true);
    expect(job.enabled!({...env,WORKER_ID:'other'})).not.toBe(true);
    expect(job.enabled!({...env,MOMENTS_WORKER_HOST:''})).not.toBe(true);
    expect(job.enabled!({...env,MOMENTS_ENABLED:'false'})).toBeNull();
  });
  it('同一事务中留原话和归属，未命中也记录修订，网络不可用不影响文字',async()=>{
    const {tx,db,transport} = fixture();
    const src = {sourceId:'private-id',sourceTitle:'内部标题',sourceType:'meeting' as const,sourceAt:null,
      passages:[{text:'先听听孩子们的意见，再考虑第二间教室。',turn:43}]};
    const skip = {...src,sourceId:'empty',passages:[]};
    vi.mocked(loadMomentSources).mockResolvedValueOnce([src,skip]);
    await runMomentBatch(tx,ws);
    expect(saveMoment).toHaveBeenCalledWith(db,ws,src,expect.objectContaining({kind:'echo',turn:43}));
    expect(saveMoment).toHaveBeenCalledWith(db,ws,skip,null);
    expect(transport).not.toHaveBeenCalled();
  });
  it('同工作区已有同句卡片时，本轮及后续轮的相同原句（含部首异体、空格标点差异）都不再入选',async()=>{
    const {tx,db}=fixture();
    const src={sourceType:'document' as const,sourceId:'a',sourceTitle:'',sourceAt:null,sourceRevision:'1',
      passages:[{text:'先听听孩⼦们的意见，再考虑第⼆间教室。',turn:null}]};
    const copy={...src,sourceId:'b',sourceRevision:'2',passages:[{text:'先听听孩子们的意见， 再考虑第二间教室。',turn:null}]};
    const other={...src,sourceId:'c',sourceRevision:'3',passages:[{text:'先听听孩子们的意见，再考虑第二家机构。',turn:null}]};
    // c 的原句与已展示的 a 只差部首与空格，被判重；d 是另一句，照常入选。
    vi.mocked(displayedMomentQuotes).mockResolvedValue([src.passages[0].text]);
    vi.mocked(loadMomentSources).mockResolvedValueOnce([copy,other]);
    expect(await runMomentBatch(tx,ws)).toBe(1);
    expect(saveMoment).toHaveBeenCalledWith(db,ws,copy,null);
    expect(saveMoment).toHaveBeenCalledWith(db,ws,other,expect.objectContaining({kind:'echo'}));
    expect(momentQuoteKey(src.passages[0].text)).toBe(momentQuoteKey(copy.passages[0].text));
    expect(momentQuoteKey(src.passages[0].text)).not.toBe(momentQuoteKey(other.passages[0].text));
  });
  it('同一工作区争锁失败时跳过',async()=>{
    const {tx,db}=fixture();
    db.query.mockResolvedValueOnce(rows({locked:false}));
    await runMomentBatch(tx,ws);
    expect(loadMomentSources).not.toHaveBeenCalled();
  });
  it('无凭据、无确认人或画意版本变化时均不发送，也不切换模型',async()=>{
    const {tx,transport,db}=fixture();
    for (const change of [{BELLA_API_KEY:''},{MOMENTS_ART_APPROVAL:'expired'},{MOMENTS_ART_CONFIRMED_BY:' '}]) {
      await generateMomentArt(tx,ws,'letter',{...env,...change});
    }
    expect(transport).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
  });
  it('先提交审计再外发，固定模型、目的地和题材，图片在独立事务入库',async()=>{
    const {tx,transport,record,db}=fixture();
    await generateMomentArt(tx,ws,'glimmer',env);
    expect(record).toEqual(['gate','commit','send','save','commit']);
    const [url,req]=transport.mock.calls[0];
    expect(url).toBe('https://bella-openapi.ke.com/v1/images/generations');
    const body=JSON.parse(String(req.body));
    expect(body.model).toBe('doubao-seedream-5.0-pro-gen');
    expect(body.prompt).toContain('窗');
    expect(JSON.stringify(body)).not.toContain(ws);
    expect(db.query.mock.calls[1][1]).toEqual(expect.arrayContaining([ws,true,'owner','public']));
    expect(db.query.mock.calls.at(-1)![1]).toEqual([ws,'glimmer',1,'image/jpeg',Buffer.from('/9j/2Q==','base64')]);
  });
  it('其他执行器已领取或已缓存时不重复外发',async()=>{
    const {tx,transport,db}=fixture();
    db.query.mockResolvedValueOnce(rows(null));
    await generateMomentArt(tx,ws,'echo',env);
    expect(transport).not.toHaveBeenCalled();
  });
  it('审计不可用、事务未提交时绝不发图',async()=>{
    const {tx,transport,db}=fixture();
    db.query.mockResolvedValueOnce(rows({attempts:1})).mockRejectedValueOnce(Error('tx failed'));
    await expect(generateMomentArt(tx,ws,'echo',env)).rejects.toThrow('tx failed');
    expect(transport).not.toHaveBeenCalled();
  });
  it('没有迁移时保持待命，按独立频率重试并可停止',async()=>{
    vi.useFakeTimers();
    const {tx,db,transport}=fixture();
    const query=vi.fn().mockResolvedValue(rows({ready:false}));
    const job=startMomentWorker({query,withWorkspaceTx:tx,env,log:vi.fn()});
    await vi.advanceTimersByTimeAsync(15*60*1000);
    expect(query).toHaveBeenCalledTimes(2);
    job.stop();
    await vi.advanceTimersByTimeAsync(15*60*1000);
    expect(query).toHaveBeenCalledTimes(2);
    expect(db.query).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });
  it('有调度器时重启约 100 秒后补跑一轮，避开旧实例仍有效的 90 秒心跳', async () => {
    vi.useFakeTimers();
    const { tx } = fixture();
    const query = vi.fn(async (sql: string) => sql.includes('FROM workspaces') ? { rows: [{ id: ws }] } : rows({ ready: true }));
    const dispatch = { enable: vi.fn(), available: vi.fn(async () => true), run: vi.fn(async () => false) };
    const job = startMomentWorker({ query, withWorkspaceTx: tx, env: { ...env, WORKER_ID: 'local-mac' }, log: vi.fn(), dispatch: dispatch as never });
    await vi.advanceTimersByTimeAsync(5);
    const scans = () => query.mock.calls.filter(([sql]) => sql.includes('FROM workspaces')).length;
    expect(scans()).toBe(1);
    await vi.advanceTimersByTimeAsync(99_000);
    expect(scans()).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(scans()).toBe(2);
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(scans()).toBe(2);
    await job.stop();
  });
  it.each(['laptop-worker', 'volcano-beijing'])('%s 每轮重新枚举工作区，单区失败不影响其余与新建工作区', async workerId => {
    vi.useFakeTimers();
    const { db, transport } = fixture();
    const ids = [ws, '420db9ab-bcb9-4519-b132-76dcb3683862'];
    const query = vi.fn(async (sql: string) => sql.includes('FROM workspaces')
      ? { rows: ids.map(id => ({ id })) } : rows({ ready: true }));
    const tx: MomentTransaction = async (_id, fn) => fn(db);
    const loader = vi.mocked(loadMomentSources);
    loader.mockRejectedValueOnce(Error('单区故障')).mockResolvedValueOnce([])
      .mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    const job = startMomentWorker({ query, withWorkspaceTx: tx, env: { ...env, WORKER_ID: workerId }, log: vi.fn() });
    await vi.advanceTimersByTimeAsync(5);
    expect(loader.mock.calls.map(call => call[1])).toEqual(ids);
    const existing = [...ids];
    ids.push('530db9ab-bcb9-4519-b132-76dcb3683863');
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
    await job.stop();
    expect(loader.mock.calls.map(call => call[1])).toEqual([...existing, ...ids]);
    const scans = query.mock.calls.filter(([sql]) => sql.includes('FROM workspaces'));
    expect(scans).toHaveLength(2);
    for (const [sql] of scans) expect(sql).not.toMatch(/\b(WHERE|LIMIT)\b/i);
    expect(transport).not.toHaveBeenCalled();
  });
  it('表就绪后按固定顺序出图，单次失败不阻塞其他主题，材料和工作区均不进入请求', async () => {
    vi.useFakeTimers();
    const { tx, db, transport } = fixture();
    const query = vi.fn().mockResolvedValueOnce(rows({ready:true})).mockResolvedValueOnce(rows({id:ws}));
    const source = {
      sourceId:'internal-id', sourceType:'meeting' as const, sourceTitle:'业务进度', sourceAt:null,
      passages:[{text:'先问问林老师愿不愿意，再约周五的日程。',turn:9}],
    };
    vi.mocked(loadMomentSources).mockResolvedValueOnce([source]);
    db.query.mockResolvedValueOnce(rows({locked:true})).mockResolvedValueOnce(rows({exists:1}));
    transport.mockResolvedValueOnce(new Response('private provider error',{status:502}));
    const log=vi.fn();
    const job=startMomentWorker({query,withWorkspaceTx:tx,env,log});
    await vi.advanceTimersByTimeAsync(5);
    job.stop();
    expect(saveMoment).toHaveBeenCalledTimes(1);
    const payloads=transport.mock.calls.map(([,req])=>JSON.parse(String(req.body)).prompt);
    expect(payloads).toEqual(['窗下日光','案头书信','江上回声','枝头新芽'].map(p=>expect.stringContaining(p)));
    for (const forbidden of [ws, source.sourceTitle, source.sourceId, '林老师', 'private provider error']) {
      expect(JSON.stringify([payloads,log.mock.calls])).not.toContain(forbidden);
    }
  });
});

describe('单区失败日志', () => {
  afterEach(() => vi.useRealTimers());
  it.each(['laptop-worker', 'volcano-beijing'])('%s 记录步骤与错误码，不记录原始错误文本', async workerId => {
    vi.useFakeTimers();
    const { db } = fixture();
    const query = vi.fn(async (sql: string) => sql.includes('FROM workspaces')
      ? { rows: [{ id: ws }] } : rows({ ready: true }));
    const tx: MomentTransaction = async (_id, fn) => fn(db);
    vi.mocked(loadMomentSources)
      .mockRejectedValueOnce(Object.assign(Error('秘密材料正文不得入日志'), { code: '40001' }))
      .mockResolvedValue([]);
    const log = vi.fn();
    const job = startMomentWorker({ query, withWorkspaceTx: tx, env: { ...env, WORKER_ID: workerId }, log });
    await vi.advanceTimersByTimeAsync(5);
    await job.stop();
    const text = log.mock.calls.map(([m]) => String(m));
    const line = text.find(m => m.includes('单个工作区处理失败'));
    expect(line).toMatch(/（document 40001）/);
    expect(line).toMatch(/40001/);
    expect(text.join('\n')).not.toContain('秘密材料');
  });
});

it('公开分析独立轮询，只在获批节点领单，停止后不再轮询',async()=>{
  const {publicEnrichmentDigest}=await import('../../../src/modules/content-library/sources/archive/publicDispatch.js');
  vi.useFakeTimers();
  try {
    for (const worker of ['local-mac','volcano-beijing','laptop-worker']) {
      const dispatch={enable:vi.fn(),available:vi.fn(async()=>true),run:vi.fn(async()=>false)};
      const query=vi.fn(async(sql:string)=>({rows:sql.includes('dispatch_enrichment')?[{id:ws}]:[]}));
      const job=startMomentWorker({query,withWorkspaceTx:fixture().tx,log:vi.fn(),dispatch:dispatch as never,
        env:{...env,WORKER_ID:worker,CONTENT_INFOGRAPHIC_WORKER_ENABLED:'false',
          PUBLIC_ENRICH_APPROVAL:publicEnrichmentDigest,PUBLIC_ENRICH_CONFIRMED_BY:'owner'}});
      await vi.advanceTimersByTimeAsync(30000);
      await job.stop();
      await vi.advanceTimersByTimeAsync(60000);
      expect(dispatch.run).toHaveBeenCalledTimes(worker==='laptop-worker'?0:1);
      if(worker!=='laptop-worker') expect(dispatch.run).toHaveBeenCalledWith(ws,'enrich',expect.any(Function));
    }
  } finally { vi.useRealTimers(); }
});
