import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ local: vi.fn(), watcher: vi.fn(), tx: vi.fn(), requireWs: vi.fn() }));
vi.mock('../../../src/middleware/auth.js', () => ({ authenticate: async () => {} }));
vi.mock('../../../src/kernel/workspace/index.js', () => ({ requireWorkspaceId: mocks.requireWs, withWorkspaceTx: mocks.tx }));
vi.mock('../../../src/modules/meeting-notes/ingest/archiveOverview.js', () => ({ readLocalArchive: mocks.local, readArchiveWatcher: mocks.watcher, buildArchiveOverview: vi.fn().mockResolvedValue({ meta: { display_state: 'degraded' } }) }));
import { registerArchiveRoutes } from '../../../src/modules/meeting-notes/routes/archive.js';

describe('archive route permissions', () => {
  it('rejects a non-super-admin before reading machine data', async () => {
    const app = Fastify();
    registerArchiveRoutes(app);
    const res = await app.inject('/archive/status');
    expect(res.statusCode).toBe(403);
    expect(mocks.local).not.toHaveBeenCalled();
    await app.close();
  });
  it('requires workspace and disables caching', async () => {
    const app = Fastify();
    app.addHook('preHandler', async req => { req.auth = { user: { isSuperAdmin: true } } as typeof req.auth; });
    mocks.requireWs.mockImplementation((_req, reply) => { reply.code(403).send({ code: 'NO_WORKSPACE' }); return null; });
    registerArchiveRoutes(app);
    const res = await app.inject('/archive/status');
    expect(res.statusCode).toBe(403);
    expect(res.headers['cache-control']).toBe('no-store');
    await app.close();
  });
});
