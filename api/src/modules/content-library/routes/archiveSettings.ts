// ADR-006 P6.2：GET / PUT /api/v1/knowledge/archive/settings。设置是全局的（来源跨工作区），只有超级管理员能看能改。
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { getClient } from '../../../db/connection.js';
import {
  ArchiveSettingsError,
  listArchiveSettingsHistory,
  readArchiveSettings,
  saveArchiveSettings,
} from '../sources/archive/settings.js';
import { archiveAlerts, readArchiveDb, readJobs, readSync } from '../sources/archive/status.js';

const body = z.object({ revision: z.number().int().positive(), settings: z.unknown() }).strict();

async function globalTx<T>(run: (db: PoolClient) => Promise<T>) {
  const db = await getClient();
  try {
    await db.query('BEGIN');
    const result = await run(db);
    await db.query('COMMIT');
    return result;
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    db.release();
  }
}

async function guarded<T>(req: FastifyRequest, reply: FastifyReply, run: (db: PoolClient) => Promise<T>) {
  reply.header('cache-control', 'no-store');
  if (!req.auth?.user.isSuperAdmin) return reply.code(403).send({ message: '文档归档设置需要超级管理员' });
  try {
    return await globalTx(run);
  } catch (err) {
    if (err instanceof z.ZodError) return reply.code(400).send({ message: '请检查文档归档设置', issues: err.issues });
    if (err instanceof ArchiveSettingsError) return reply.code(err.status).send({ message: err.message });
    throw err;
  }
}

async function view(db: PoolClient) {
  const [current, history, workspaces] = await Promise.all([
    readArchiveSettings(db),
    listArchiveSettingsHistory(db),
    db.query<{ slug: string; name: string }>('SELECT slug, name FROM workspaces ORDER BY name'),
  ]);
  return { ...current, history, workspaces: workspaces.rows };
}

/** P6.5 监控：同步 → 抽取 → 发布 → 分析四段状态与告警 */
async function status(db: PoolClient) {
  await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const { settings, revision } = await readArchiveSettings(db);
  const [sync, jobs, dbState] = await Promise.all([readSync(), readJobs(), readArchiveDb(db, settings)]);
  return {
    generatedAt: new Date().toISOString(),
    settings: { revision, autoPublish: settings.autoPublish, enrichment: settings.enrichment, ingestIntervalMinutes: settings.ingestIntervalMinutes, holds: settings.holds.length },
    sync,
    jobs,
    ...dbState,
    alerts: archiveAlerts({ sync, jobs, db: dbState, settings }),
  };
}

export function registerArchiveSettings(app: FastifyInstance) {
  app.get('/archive/status', (req, reply) => guarded(req, reply, status));
  app.get('/archive/settings', (req, reply) => guarded(req, reply, view));
  app.put('/archive/settings', (req, reply) =>
    guarded(req, reply, async (db) => {
      const { revision, settings } = body.parse(req.body);
      await saveArchiveSettings(db, settings, revision, req.auth!.user.id);
      return view(db);
    }),
  );
}
