import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { meetingNotesRoutes } from '../../../src/modules/meeting-notes/ingest/routes.js';
import { meetingNotesApi } from '../../../../webapp/src/api/meetingNotes.js';

describe('new meeting upload to analysis queue', () => {
  const app = Fastify();
  const source = { id: 'source', kind: 'upload', config: {} as Record<string, unknown>, workspaceId: 'workspace-99wiki' };
  const enqueue = vi.fn();
  const engine = { parseMeeting: vi.fn().mockResolvedValue({ ok: true }), runEngine: { enqueue } };
  const service = {
    listSources: async () => [source],
    getSource: async () => source,
    runImport: vi.fn(async (_id, _trigger, adapter) => {
      const [draft] = await adapter.fetchDrafts(source);
      return { assetIds: [draft.title], status: 'succeeded' };
    }),
  };
  let uploadDir: string;
  beforeAll(async () => {
    uploadDir = await mkdtemp(join(tmpdir(), 'meeting-upload-test-'));
    vi.stubEnv('UPLOAD_DIR', uploadDir);
    vi.stubEnv('ADMIN_API_KEY', 'dev-api-key');
    vi.stubEnv('VITE_API_KEY', 'dev-api-key');
    vi.stubEnv('MN_AUTO_CP', '1');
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
  beforeEach(() => enqueue.mockReset().mockResolvedValue({ ok: true, runId: 'queued-run' }));
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await app.close();
    await rm(uploadDir, { recursive: true, force: true });
  });

  it.each([
    ['普通会议', '下周继续跟进。', 'staged'],
    ['重要会议', '董事会决定本次预算。', 'claude-cli'],
  ])('%s uses the server policy and returns the queued run', async (_label, transcript, expected) => {
    const result = await meetingNotesApi.uploadMeetingTask(new File([transcript], 'meeting.txt'), 'auto');
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({
      scope: { kind: 'meeting', id: 'meeting.txt' }, mode: expected,
      modeDecision: expect.objectContaining({ auto: true }),
    }));
    expect(result.runs).toEqual([{ id: 'queued-run', assetId: 'meeting.txt', mode: expected, state: 'queued' }]);
  });

  it('keeps an explicit mode and defers enqueue for custom expert selection', async () => {
    const file = new File(['董事会决定本次预算。'], 'meeting.txt');
    await meetingNotesApi.uploadMeetingTask(file, 'staged');
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ mode: 'staged', modeDecision: undefined }));
    const custom = await meetingNotesApi.uploadMeetingTask(file, 'auto', { autoParse: false });
    expect(custom.import.assetIds).toEqual(['meeting.txt']);
    expect(custom.runs).toEqual([]);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('carries the configured archive worker and source workspace into enqueue', async () => {
    source.config = { defaults: { workerHint: 'laptop-worker' } };
    try {
      await meetingNotesApi.uploadMeetingTask(new File(['继续跟进会议事项。'], 'archive.txt'), 'staged');
      expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({
        mode: 'staged', workspaceId: 'workspace-99wiki', metadata: { workerHint: 'laptop-worker' },
      }));
    } finally { source.config = {}; }
  });

  it('opens the canonical meeting when deduplication skips generation', async () => {
    enqueue.mockResolvedValue({ ok: false, reason: 'duplicate-of:original' });
    const result = await meetingNotesApi.uploadMeetingTask(new File(['下周继续跟进。'], 'copy.txt'), 'auto');
    expect(result).toMatchObject({ duplicateOf: 'original', runs: [] });
  });
});
