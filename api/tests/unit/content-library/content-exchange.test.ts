import { afterEach, expect, it, vi } from 'vitest';
import { startContentExchangeWorker } from '../../../src/modules/content-library/moments/worker.js';
import { momentArtDigest } from '../../../src/modules/content-library/moments/art.js';
import { composeMomentCardScene, SONG_CARD_ART_STYLE } from '../../../src/modules/content-library/moments/cardArt.js';
import { publicEnrichmentDigest } from '../../../src/modules/content-library/sources/archive/publicDispatch.js';
import { ENRICH_SYSTEM, enrichPrompt } from '../../../src/modules/content-library/sources/archive/enrich.js';
import { computeContentTask, contentCapabilities } from '../../../src/modules/content-library/remoteCompute.js';
import { infographicInstructions } from '../../../src/modules/content-library/remotePrompts.js';

const ws = '530db9ab-bcb9-4519-b132-76dcb3683863';
const id = '00000000-0000-4000-8000-000000000001';
const destination = 'https://bella-openapi.ke.com/v1/images/generations';
const textDestination = 'https://bella-openapi.ke.com/v1/messages';
const raster = { mimeType: 'image/jpeg', data: '/9j/2Q==' };
const output = JSON.stringify({ fiveW2H: {}, factCheck: {}, expertView: {}, consensusMap: {} });
const env = { WORKER_ID: 'volcano-beijing', BELLA_DISABLE_CLAUDE_SETTINGS: 'true' };
const remote = { ...env, BELLA_API_KEY: 'remote-only' };
const approved = {
  PUBLIC_ENRICH_APPROVAL: publicEnrichmentDigest, PUBLIC_ENRICH_CONFIRMED_BY: 'owner',
  MOMENTS_ART_APPROVAL: momentArtDigest, MOMENTS_ART_CONFIRMED_BY: 'owner',
};
const { write } = vi.hoisted(() => ({ write: vi.fn() }));
vi.mock('../../../src/modules/content-library/moments/claude.js', () => ({
  createMomentWriter: (e: NodeJS.ProcessEnv) => e.BELLA_API_KEY
    ? { model: 'glm-5.3-flash', destination: 'https://bella-openapi.ke.com/v1/messages', write } : null,
}));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

function setup(options: {
  approvals?: NodeJS.ProcessEnv; offline?: boolean; online?: () => boolean; deny?: boolean; expired?: boolean;
  image?: { system: string; prompt: string; revision: string; destination?: string }; result?: unknown;
} = {}) {
  vi.useFakeTimers();
  const events: string[] = [];
  let unclaimed = !!options.image;
  const query = vi.fn(async (sql: string, args?: unknown[]) => {
    const rows = (row: unknown) => ({ rows: row ? [row] : [] });
    if (sql.includes('FROM workspaces')) return rows({ id: ws });
    if (sql.includes('AS ready')) return rows({ ready: true, writing: true });
    if (sql.includes("to_regclass('content_infographic_jobs')")) return rows({ jobs: 'jobs', workers: 'workers' });
    if (sql.includes('SELECT worker, features')) return rows({
      worker: env.WORKER_ID, instance: 'registered', features: ['infographic'], free: 1,
    });
    if (sql.includes('FROM content_infographic_jobs') && sql.includes("status = 'queued'"))
      return rows(unclaimed && { id });
    if (sql.includes("SET status = 'running'")) {
      unclaimed = false;
      return rows({ id, workspace_id: ws, attempts: 1, input_hash: 'cache-key', destination: options.image?.destination ?? destination,
        system_prompt: options.image!.system, user_prompt: options.image!.prompt, revision: options.image!.revision });
    }
    if (sql.includes("SET status = 'succeeded'")) return { rows: [], rowCount: options.expired ? 0 : 1 };
    if (sql.includes('SELECT q.raw_id')) return rows({
      raw_id: id, revision: 'rev', asset_id: 'internal-id', title: '公开标题', body: '公开正文',
    });
    if (sql.includes('UPDATE dispatch_enrichment SET attempt=')) return rows({ attempt: 1 });
    if (sql.includes('UPDATE archive_raw_records')) return rows({ id });
    if (sql.includes('SELECT 1 FROM cl_moments')) return rows({ exists: true });
    if (sql.includes('INSERT INTO cl_moment_art')) return rows(args?.[1] === 'echo' && { attempts: 1 });
    if (sql.includes('kernel_egress_audit')) {
      events.push('gate');
      return rows(!options.deny && { id: 'audit' });
    }
    return rows(null);
  });
  const dispatch = {
    enable: vi.fn(), available: async () => true, instance: 'registered',
    run: vi.fn(async (_ws: string, _task: string, job: () => Promise<void>) => { await job(); return true; }),
  };
  const remoteCompute = vi.fn(async (kind: string, payload: Record<string, string>) => {
    events.push(kind);
    return options.result ?? (kind === 'enrich' ? output : raster);
  });
  const worker = startContentExchangeWorker({
    env: { ...env, ...options.approvals }, query, dispatch: dispatch as never, remoteCompute, log: vi.fn(),
    online: options.online ?? (() => !options.offline),
    withWorkspaceTx: async (workspace, run) => {
      expect(workspace).toBe(ws);
      const value = await run({ query });
      events.push('commit');
      return value;
    },
  });
  return { query, remoteCompute, worker, events, dispatch };
}

it('Mini 不需要模型密钥，独立领取审批过的公开文档与固定主题，先提交审计，回执由 Mini 校验写库', async () => {
  const { query, worker, dispatch, events, remoteCompute } = setup({ approvals: approved });
  await vi.advanceTimersByTimeAsync(30_000);
  await worker.stop();
  expect(dispatch.enable.mock.calls.flat().sort()).toEqual(['art', 'enrich', 'infographic']);
  expect(dispatch.run.mock.calls.map(c => c[1])).toEqual(['art', 'enrich']);
  expect(events.join(',')).toMatch(/gate,commit,art,.*gate,commit,enrich/);
  const [[kind, art], [analysis, doc]] = remoteCompute.mock.calls;
  expect(kind).toBe('art');
  expect(art).toEqual({ workspaceId: ws, taskId: expect.any(String), subtype: 'catalog', scene: 'echo', digest: momentArtDigest });
  expect(analysis).toBe('enrich');
  expect(doc).toEqual({ workspaceId: ws, taskId: expect.any(String), digest: publicEnrichmentDigest,
    destination: textDestination, prompt: enrichPrompt('公开标题', '公开正文') });
  expect(doc.taskId).not.toBe(art.taskId);
  expect(query.mock.calls.find(([s]) => s.includes('UPDATE archive_raw_records'))?.[1]).toContain(output);
  expect(query.mock.calls.find(([s]) => s.includes('UPDATE cl_moment_art'))?.[1]).toContainEqual(Buffer.from(raster.data, 'base64'));
  expect(write).not.toHaveBeenCalled();
  write.mockResolvedValueOnce(output);
  expect(await computeContentTask('enrich', doc, remote)).toBe(output);
  expect(write).toHaveBeenCalledWith(ENRICH_SYSTEM, doc.prompt);
  await expect(computeContentTask('enrich', { ...doc, digest: 'bad' }, remote)).rejects.toThrow();
  expect(write).toHaveBeenCalledTimes(1);
  const fetch = vi.fn(async (_url: string, _req: RequestInit) => Response.json({ data: [{ b64_json: raster.data }] }));
  vi.stubGlobal('fetch', fetch);
  expect(await computeContentTask('art', art, remote)).toEqual(raster);
  expect(JSON.parse(fetch.mock.calls[0][1].body).prompt).toContain('江上回声');
});

it.each([{ approvals: {} }, { approvals: approved, deny: true }, { approvals: approved, offline: true }])(
  '缺少审批、审计或节点掉线时不派发，不能在 Mini 本机降级计算', async options => {
    const { worker, remoteCompute, query } = setup({ ...options, approvals: { ...options.approvals, BELLA_API_KEY: 'local' } });
    await vi.advanceTimersByTimeAsync(30_000);
    await worker.stop();
    expect(remoteCompute).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(query.mock.calls.some(([s]) => s.includes('pg_try_advisory_xact_lock'))).toBe(false);
  },
);

const infographic = { system: infographicInstructions, prompt: '{"evidence":[{"title":"公开资料"}]}', revision: 'rev' };
const card = { system: SONG_CARD_ART_STYLE, prompt: composeMomentCardScene({
  title: 'secret-title', quote: 'secret-quote', body: 'secret-body', kind: 'echo',
}), revision: 'moment-card-art-v1' };

it.each([['infographic', infographic], ['art', card]] as const)(
  '%s 共用原出图队列，远端只接收已审核的提示词，Mini 校验结果并限定当前领取者和轮次', async (task, image) => {
    const { worker, remoteCompute, query } = setup({ image });
    await vi.advanceTimersByTimeAsync(5);
    await worker.stop();
    expect(remoteCompute).toHaveBeenCalledOnce();
    const [kind, payload] = remoteCompute.mock.calls[0];
    expect(kind).toBe(task);
    expect(payload).toEqual({ workspaceId: ws, taskId: expect.any(String), destination, system: image.system,
      prompt: image.prompt, ...(task === 'art' ? { subtype: 'card' } : {}) });
    expect(JSON.stringify(payload)).not.toMatch(/secret-|cache-key|owner/);
    const completed = query.mock.calls.find(([s]) => s.includes("SET status = 'succeeded'"));
    expect(completed?.[0]).toMatch(/status = 'running'.*claimed_by.*attempts/s);
    expect(query.mock.calls.find(([s]) => s.includes('INSERT INTO content_model_job_cache'))?.[1])
      .toEqual([ws, 'cache-key', JSON.stringify(raster)]);
    const fetch = vi.fn(async (_url: string, _req: RequestInit) => Response.json({ data: [{ b64_json: raster.data }] }));
    vi.stubGlobal('fetch', fetch);
    expect(await computeContentTask(task, payload, remote)).toEqual(raster);
    expect(fetch).toHaveBeenCalledWith(destination, expect.objectContaining({ body: expect.stringContaining(task === 'art' ? '宋代' : '证据') }));
    expect(JSON.parse(String(fetch.mock.calls[0][1].body)).model).toBe('doubao-seedream-5.0-pro-gen');
    for (const tamper of [{ system: 'injected' }, { destination: 'https://other.example' }, { sql: 'SELECT' }])
      await expect(computeContentTask(task, { ...payload, ...tamper }, remote)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it('过期的出图回执不能覆盖新结果', async () => {
  const { worker, query, remoteCompute } = setup({ image: infographic, expired: true });
  await vi.advanceTimersByTimeAsync(5);
  await worker.stop();
  expect(remoteCompute).toHaveBeenCalledOnce();
  expect(query.mock.calls.some(([s]) => s.includes('INSERT INTO content_model_job_cache'))).toBe(false);
});

it('无效回执不能写缓存、原始分析或主题图，也不能转为完成', async () => {
  const { worker, query, remoteCompute } = setup({ image: card, approvals: approved, result: 'bad' });
  await vi.advanceTimersByTimeAsync(30_000);
  await worker.stop();
  expect(remoteCompute).toHaveBeenCalledTimes(3);
  expect(query.mock.calls.some(([s]) => /INSERT INTO content_model_job_cache|UPDATE archive_raw_records|SET mime_type|SET status = 'succeeded'/.test(s))).toBe(false);
});

it('按远端本地凭据报告能力，Mini 的审批不充当模型密钥', () => {
  expect(contentCapabilities({ ...env, ...approved })).toEqual([]);
  expect(contentCapabilities(remote).sort()).toEqual(['art', 'enrich', 'infographic']);
});

it('初次心跳离线不领取，恢复后能继续轮询，停止后不再领取', async () => {
  let online = false;
  const { worker, query, remoteCompute } = setup({ image: card, online: () => online });
  await vi.advanceTimersByTimeAsync(6000);
  expect(query).not.toHaveBeenCalled();
  online = true;
  await vi.advanceTimersByTimeAsync(3000);
  expect(remoteCompute).toHaveBeenCalledOnce();
  await worker.stop();
  query.mockClear();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(query).not.toHaveBeenCalled();
});

it.each([{ ...card, system: 'unreviewed' }, { ...card, prompt: 'secret-quote' }, { ...infographic, prompt: 'raw file' }])(
  '校验失败的出图快照在 Mini 拒绝，不能传往计算节点', async image => {
    const { worker, remoteCompute } = setup({ image });
    await vi.advanceTimersByTimeAsync(5);
    await worker.stop();
    expect(remoteCompute).not.toHaveBeenCalled();
  },
);

it('阶段一只启用 enrich，保留存量队列，未开启配图时不查询出图任务', async () => {
  const { worker, query, dispatch, remoteCompute } = setup({
    image: card,
    approvals: {
      PUBLIC_ENRICH_APPROVAL: publicEnrichmentDigest, PUBLIC_ENRICH_CONFIRMED_BY: 'owner',
      CONTENT_INFOGRAPHIC_WORKER_ENABLED: 'false', MOMENTS_ART_CONFIRMED_BY: 'owner',
      MOMENTS_WRITING_APPROVAL: 'independent',
    },
  });
  await vi.advanceTimersByTimeAsync(30_000);
  await worker.stop();
  expect(dispatch.enable.mock.calls.flat()).toEqual(['enrich']);
  expect(remoteCompute.mock.calls.map(([kind]) => kind)).toEqual(['enrich']);
  expect(query.mock.calls.some(([s]) => /content_infographic_jobs|cl_moment_art|cl_moments/.test(s))).toBe(false);
});

it('旧版一笺一画待处理快照保留原版画风和原缓存键', async () => {
  const legacy = '宋代院体小景，绢本设色，细笔勾勒，低饱和石青、赭石与温润米白。横幅三比二，物象主次分明，画面通透留白。无人物、文字、题跋、印章字样、水印或边框。';
  const { worker, remoteCompute, query } = setup({ image: { ...card, system: legacy } });
  await vi.advanceTimersByTimeAsync(5);
  await worker.stop();
  expect(remoteCompute).toHaveBeenCalledWith('art', expect.objectContaining({ system: legacy }));
  expect(query.mock.calls.find(([s]) => s.includes('INSERT INTO content_model_job_cache'))?.[1]?.[1]).toBe('cache-key');
});

it('公开分析及主题画审批摘要与迁移前相同', () => {
  expect(publicEnrichmentDigest).toBe('100170b44a2b914b177e664fd51a8361d454db31091f63adc4c1ca451e2821be');
  expect(momentArtDigest).toBe('26d94666addbd75e0e5b53eae2502baa889613ef934fc42bd2e99915ee974252');
});

it.each([card, infographic])('Mini 不允许把已有出图任务转发至其他 HTTPS 网关', async image => {
  const { worker, remoteCompute } = setup({ image: { ...image, destination: 'https://other.example/v1/images/generations' } });
  await vi.advanceTimersByTimeAsync(5);
  await worker.stop();
  expect(remoteCompute).not.toHaveBeenCalled();
});

it.each([
  { BELLA_BASE_URL: 'https://other.example' },
  { BELLA_API_BASE_URL: 'https://bella-openapi.ke.com/unapproved' },
  { CONTENT_INFOGRAPHIC_MODEL: 'another-image-model' },
  { BELLA_INFOGRAPHIC_MODEL: 'another-image-model' },
  { MOMENTS_CARD_ART_MODEL: 'another-image-model' },
  { CONTENT_INFOGRAPHIC_PROVIDER: 'gemini', GEMINI_API_KEY: 'test' },
])('计算节点拒绝未获批的出图配置，不上报能力或调用模型', async overrides => {
  const settings = { ...remote, ...overrides };
  const fetch = vi.fn(async () => Response.json({ data: [{ b64_json: raster.data }] }));
  vi.stubGlobal('fetch', fetch);
  expect(contentCapabilities(settings)).toEqual(['enrich']);
  const common = { workspaceId: ws, taskId: 'a'.repeat(64), destination };
  for (const [kind, image] of [['art', card], ['infographic', infographic]] as const) {
    const job = { ...common, system: image.system, prompt: image.prompt, ...(kind === 'art' ? { subtype: 'card' } : {}) };
    await expect(computeContentTask(kind, job, settings)).rejects.toThrow();
  }
  expect(fetch).not.toHaveBeenCalled();
});
