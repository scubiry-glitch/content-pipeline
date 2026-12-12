import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import type { MeetingNotesEngine } from '../../../src/modules/meeting-notes/MeetingNotesEngine.js';
import { createRouter } from '../../../src/modules/meeting-notes/router.js';

it('only accepts a short meeting when staged is requested and the transcript has a body', async () => {
  let content = '双方决定下周一提交第一版方案。';
  const enqueueRun = vi.fn().mockResolvedValue({ ok: true, runId: 'test-run' });
  const workspaceId = '33333333-3333-4333-8333-333333333333';
  const query = async (sql: string, params: unknown[]) => {
    if (sql.includes('SELECT workspace_id::text AS workspace_id FROM assets')) return { rows: [{ workspace_id: workspaceId }] };
    expect(sql).toContain('workspace_id = $2');
    expect(params[1]).toBe(workspaceId);
    if (sql.includes('SELECT id FROM assets')) return { rows: [{ id: params[0] }] };
    if (sql.includes('SUM(LENGTH(content))')) return { rows: [{ total: content.length }] };
    if (sql.includes('SELECT content FROM assets')) return { rows: [{ content }] };
    throw new Error('Unexpected preflight query');
  };
  const app = Fastify();
  const send = (mode: string, allowShortTranscript: boolean, archiveBatchId?: string) => app.inject({
    method: 'POST', url: '/runs',
    headers: { 'x-api-key': process.env.ADMIN_API_KEY || 'dev-api-key-change-in-production' },
    payload: { scope: { kind: 'meeting', id: '11111111-1111-1111-1111-111111111111' }, axis: 'all', mode, allowShortTranscript, archiveBatchId },
  });
  vi.stubEnv('MN_MIN_TRANSCRIPT_CHARS', '2000');
  try {
    await app.register(createRouter({ deps: { db: { query } }, enqueueRun } as unknown as MeetingNotesEngine));
    expect((await send('staged', false)).json().code).toBe('INSUFFICIENT_TRANSCRIPT');
    expect((await send('api-oneshot', true)).json().code).toBe('INSUFFICIENT_TRANSCRIPT');
    expect((await send('staged', true)).statusCode).toBe(200);
    expect((await send('staged', true, 'batch-123')).statusCode).toBe(200);
    expect(enqueueRun).toHaveBeenLastCalledWith(expect.objectContaining({ archiveBatchId: 'batch-123', workspaceId }));
    expect((await send('staged', true, 'bad id')).json().code).toBe('INVALID_ARCHIVE_BATCH_ID');
    expect((await send('api-oneshot', true, 'batch-123')).json().code).toBe('INVALID_ARCHIVE_BATCH_ID');
    content = '发言人(00:00:00):\n**。';
    expect((await send('staged', true)).json().code).toBe('INSUFFICIENT_TRANSCRIPT');
    expect(enqueueRun).toHaveBeenCalledTimes(2);
  } finally {
    await app.close();
    vi.unstubAllEnvs();
  }
});
