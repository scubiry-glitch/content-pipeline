import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { okrCoverageFixture } from '../../helpers/okrCoverageFixture.js';
import { withOkrPilotMirror } from '../../helpers/okrPilotMirror.js';
import { claimAndProcessOnce } from '../../../src/kernel/events/index.js';
import {
  consumeDocument,
  DOCUMENT_CONSUMER,
} from '../../../src/modules/content-library/documents/consumer.js';
import { storeDocument } from '../../../src/modules/content-library/documents/store.js';
import { knowledgeViewRoutes } from '../../../src/modules/content-library/routes/views.js';

const home = randomUUID();
const session = randomBytes(32).toString('hex');
const jobSchema = z
  .object({
    taskId: z.string().uuid(),
    worker: z.string().min(1),
    title: z.literal('海港验收'),
    text: z.literal('合成样本：纸帆完成一次验收。'),
  })
  .strict();
const reportSchema = z
  .object({
    taskId: z.string().uuid(),
    worker: z.string(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    points: z
      .array(z.object({ unit: z.literal('paragraph'), index: z.literal(1), text: z.string() }).strict())
      .length(1),
  })
  .strict();
let fixture: Awaited<ReturnType<typeof okrCoverageFixture>>;
// Only this fixture's SQL connection and one ephemeral viewer can enter the isolated projection.
vi.mock('../../../src/db/connection.js', async (orig) => ({
  ...(await orig<object>()),
  getClient: () => fixture.pool.connect(),
}));
vi.mock('../../../src/services/auth/sessions.js', async (orig) => ({
  ...(await orig<object>()),
  resolveSession: async (token: string) =>
    token === session
      ? { user: { id: 'pilot-reader' }, currentWorkspace: { id: home }, workspaces: [] }
      : null,
}));

async function prepareDocumentTables() {
  const db = fixture.pool;
  await db.query(await readFile('src/db/migrations/045-kernel-outbox.sql', 'utf8'));
  // This text-only fixture accepts NULL embeddings only.
  await db.query(`CREATE DOMAIN vector AS text CHECK (VALUE IS NULL);
    ALTER TABLE assets ADD COLUMN content text, ADD COLUMN content_type text, ADD COLUMN filename text,
      ADD COLUMN source text, ADD COLUMN type text, ADD COLUMN tags jsonb, ADD COLUMN auto_tags jsonb,
      ADD COLUMN quality_score numeric, ADD COLUMN embedding vector, ADD COLUMN domain text,
      ADD COLUMN taxonomy_code text, ADD COLUMN theme_id text, ADD COLUMN document_sha256 text,
      ALTER COLUMN confidentiality SET DEFAULT 'public';
    CREATE UNIQUE INDEX document_hash ON assets(workspace_id,document_sha256)
      WHERE document_sha256 IS NOT NULL AND is_deleted IS NOT TRUE;
    ALTER TABLE content_document_candidates ADD COLUMN document_sha256 text, ADD PRIMARY KEY(workspace_id,asset_id);
    CREATE TABLE content_facts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),asset_id text,subject text,
      predicate text,object text,context jsonb,confidence numeric,is_current boolean)`);
}

// The operator relays the two distinct T3 messages as files. Never synthesize a missing remote reply.
async function waitForReplay(file: string) {
  const deadline = Date.now() + 240000;
  for (;;) {
    try {
      return JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || Date.now() > deadline) throw error;
      await delay(250);
    }
  }
}

it('一笔合成任务的两次回报只产生一份文档、事实、消费回执及 KR 链接', async () => {
  const app = Fastify();
  const relay = process.env.OKR_PILOT_WORKER_DIR;
  const job = jobSchema.parse(
    relay
      ? JSON.parse(await readFile(join(relay, 'job.json'), 'utf8'))
      : { taskId: randomUUID(), worker: 'fixture', title: '海港验收', text: '合成样本：纸帆完成一次验收。' },
  );
  const sha256 = createHash('sha256').update(job.text, 'utf8').digest('hex');
  const expected = {
    taskId: job.taskId,
    worker: job.worker,
    sha256,
    points: [{ unit: 'paragraph', index: 1, text: job.text }],
  };
  async function accept(input: unknown) {
    const result = reportSchema.parse(input);
    expect(result).toEqual(expected);
    const db = await fixture.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("SELECT set_config('app.workspace_id',$1,true)", [home]);
      const doc = await storeDocument(db, home, {
        id: job.taskId,
        title: job.title,
        text: job.text,
        format: 'txt',
        filename: 'pilot.txt',
        tags: [],
        autoTags: [],
        quality: null,
        embedding: [],
        sha256: result.sha256,
        points: result.points,
        signalTier: 'high',
      });
      expect(doc.id).toBe(job.taskId);
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
    return claimAndProcessOnce(fixture.pool, DOCUMENT_CONSUMER, 'doc.ingested', consumeDocument, {
      workspaceId: home,
    });
  }
  async function outcomes() {
    const db = fixture.pool;
    const { rows } = await db.query(
      `SELECT a.id AS document, f.id AS fact, c.event_id AS receipt
      FROM assets a JOIN content_document_candidates d ON (d.workspace_id,d.asset_id)=(a.workspace_id,a.id)
      JOIN content_facts f ON f.asset_id=a.id AND f.context->>'workspaceId'=a.workspace_id::text
      JOIN kernel_outbox e ON e.workspace_id=a.workspace_id AND e.payload->>'assetId'=a.id
      JOIN kernel_outbox_consumed c ON c.event_id=e.id AND c.workspace_id=a.workspace_id
      WHERE a.workspace_id=$1 AND c.consumer=$2 AND f.object=$3`,
      [home, DOCUMENT_CONSUMER, job.text],
    );
    expect(rows).toHaveLength(1);
    const counts = await db.query(`SELECT (SELECT count(*) FROM assets)::int AS documents,
      (SELECT count(*) FROM content_facts)::int AS facts,(SELECT count(*) FROM kernel_outbox)::int AS events,
      (SELECT count(*) FROM kernel_outbox_consumed)::int AS receipts`);
    expect(counts.rows[0]).toEqual({ documents: 1, facts: 1, events: 1, receipts: 1 });
    return rows[0];
  }
  try {
    fixture = await okrCoverageFixture(home, 'BK-O2', 'BK-O2-KR1');
    await prepareDocumentTables();
    const path = '/api/v1/knowledge/okr-coverage/BK-O2/BK-O2-KR1?workspaceId=' + home;
    app.addHook('onRequest', async (req, reply) => {
      if (req.method !== 'GET' || req.raw.url !== path) return reply.code(404).send();
    });
    await app.register(knowledgeViewRoutes, { prefix: '/api/v1/knowledge' });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    await withOkrPilotMirror(origin, home, async (read) => {
      async function check(count: number) {
        const local = await app.inject({
          method: 'GET',
          url: path,
          headers: { authorization: 'Bearer ' + session },
        });
        expect(local.json().data).toMatchObject({ id: 'BK-O2-KR1', linkCount: count });
        const page = await read(session);
        expect(page.code).toBe(200);
        expect(page.body).toContain(count + ' 条链接');
      }
      await check(0);
      const first = relay ? JSON.parse(await readFile(join(relay, 'first.json'), 'utf8')) : expected;
      expect(await accept(first)).toBe(true);
      const saved = await outcomes();
      await check(1);
      if (relay)
        await writeFile(join(relay, 'accepted.json'), JSON.stringify(saved), { flag: 'wx', mode: 0o600 });
      const retry = relay ? await waitForReplay(join(relay, 'retry.json')) : expected;
      expect(await accept(retry)).toBe(false);
      expect(await outcomes()).toEqual(saved);
      await check(1);
    });
  } finally {
    await app.close();
    await fixture?.close();
  }
}, 300000);
