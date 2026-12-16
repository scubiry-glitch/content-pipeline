// 上传即绑定分组：新建会议时选的分组在分析入队之前写入 mn_scope_members（概念模型 ADR §6 第 3、4 条）。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { meetingNotesRoutes } from '../../../src/modules/meeting-notes/ingest/routes.js';
import { meetingNotesApi } from '../../../../webapp/src/api/meetingNotes.js';

const CLIENT_A = '11111111-1111-4111-8111-111111111111';
const CLIENT_B = '22222222-2222-4222-8222-222222222222';
const PROJECT_A = '33333333-3333-4333-8333-333333333333';
const PROJECT_B = '44444444-4444-4444-8444-444444444444';
const FOREIGN = '55555555-5555-4555-8555-555555555555';

describe('upload binds the chosen scopes before analysis is queued', () => {
  const app = Fastify();
  const source = { id: 'source', kind: 'upload', config: {} };
  const calls: string[] = [];
  /** 本工作区可见的分组；FOREIGN 不在其中（其他工作区） */
  const visible = [
    { id: CLIENT_A, kind: 'client' },
    { id: CLIENT_B, kind: 'client' },
    { id: PROJECT_A, kind: 'project' },
    { id: PROJECT_B, kind: 'project' },
  ];
  const enqueue = vi.fn();
  const bindMeeting = vi.fn();
  const query = vi.fn(async (_sql: string, params: unknown[]) => ({
    rows: visible.filter((s) => (params[0] as string[]).includes(s.id)),
  }));
  const engine = {
    parseMeeting: vi.fn().mockResolvedValue({ ok: true }),
    runEngine: { enqueue },
    scopes: { bindMeeting },
    deps: { db: { query } },
  };
  const service = {
    listSources: async () => [source],
    getSource: async () => source,
    runImport: vi.fn(async (_id: string, _trigger: string, adapter: any) => {
      const [draft] = await adapter.fetchDrafts(source);
      return { assetIds: [draft.title], status: 'succeeded' };
    }),
  };
  let uploadDir: string;

  beforeAll(async () => {
    uploadDir = await mkdtemp(join(tmpdir(), 'meeting-upload-scope-test-'));
    vi.stubEnv('UPLOAD_DIR', uploadDir);
    vi.stubEnv('ADMIN_API_KEY', 'dev-api-key');
    vi.stubEnv('VITE_API_KEY', 'dev-api-key');
    await app.register(multipart);
    await app.register(meetingNotesRoutes, {
      prefix: '/api/v1/meeting-notes', pathPrefix: '/sources', service: service as any, engine: engine as any,
    });
    await app.ready();
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const req = new Request(new URL(url, 'http://localhost'), init);
      const res = await app.inject({
        method: 'POST', url, headers: Object.fromEntries(req.headers),
        payload: Buffer.from(await req.arrayBuffer()),
      });
      return new Response(res.body, { status: res.statusCode });
    });
  });
  beforeEach(() => {
    calls.length = 0;
    enqueue.mockReset().mockImplementation(async () => { calls.push('enqueue'); return { ok: true, runId: 'queued-run' }; });
    bindMeeting.mockReset().mockImplementation(async (scopeId: string) => { calls.push(`bind:${scopeId}`); });
    query.mockClear();
    service.runImport.mockClear();
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await app.close();
    await rm(uploadDir, { recursive: true, force: true });
  });

  const upload = (scopeIds: string[], autoParse = true) =>
    meetingNotesApi.uploadMeetingTask(new File(['下周继续跟进。'], 'meeting.txt'), 'staged', { scopeIds, autoParse });

  it('binds every chosen scope (several 相关方 + one project) before enqueueing the run', async () => {
    const result = await upload([CLIENT_A, CLIENT_B, PROJECT_A]);
    expect(service.runImport).toHaveBeenCalledWith(expect.any(String), 'upload', expect.any(Object), { manualScopes: true });
    expect(bindMeeting).toHaveBeenCalledTimes(3);
    for (const id of [CLIENT_A, CLIENT_B, PROJECT_A]) {
      expect(bindMeeting).toHaveBeenCalledWith(id, 'meeting.txt', expect.objectContaining({ reason: 'bound-at-upload' }));
    }
    expect(calls.indexOf('enqueue')).toBeGreaterThan(calls.lastIndexOf(`bind:${PROJECT_A}`));
    expect(calls.filter((c) => c.startsWith('bind:'))).toHaveLength(3);
    expect(result).toMatchObject({ scopeBindings: { bound: [CLIENT_A, CLIENT_B, PROJECT_A], failed: [] } });
  });

  it('still binds when analysis is deferred (custom expert selection)', async () => {
    await upload([CLIENT_A], false);
    expect(bindMeeting).toHaveBeenCalledWith(CLIENT_A, 'meeting.txt', expect.objectContaining({ reason: 'bound-at-upload' }));
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('rejects a scope from another workspace before importing anything', async () => {
    await expect(upload([CLIENT_A, FOREIGN])).rejects.toThrow(/400/);
    expect(service.runImport).not.toHaveBeenCalled();
    expect(bindMeeting).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('rejects more than one project (projects stay single-choice)', async () => {
    await expect(upload([PROJECT_A, PROJECT_B])).rejects.toThrow(/400/);
    expect(service.runImport).not.toHaveBeenCalled();
  });

  it('rejects a malformed scope id', async () => {
    await expect(upload(['not-a-uuid'])).rejects.toThrow(/400/);
    expect(service.runImport).not.toHaveBeenCalled();
  });

  it('keeps the old behaviour when no scope is chosen', async () => {
    const result = await upload([]);
    expect(query).not.toHaveBeenCalled();
    expect(bindMeeting).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(result).not.toHaveProperty('scopeBindings');
  });

  it('reports a binding failure without losing the upload', async () => {
    bindMeeting.mockImplementation(async (scopeId: string) => {
      if (scopeId === CLIENT_B) throw new Error('boom');
      calls.push(`bind:${scopeId}`);
    });
    const result = await upload([CLIENT_A, CLIENT_B]);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ scopeBindings: { bound: [CLIENT_A], failed: [CLIENT_B] } });
  });
});
