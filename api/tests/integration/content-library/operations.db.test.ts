import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { workspaceTestDatabase } from '../../helpers/workspaceTestDatabase.js';
import { recordRun, readRuns } from '../../../src/modules/content-library/operations/runs.js';
const ws = randomUUID(),
  other = randomUUID();
let fixture: Awaited<ReturnType<typeof workspaceTestDatabase>>;
vi.mock('../../../src/db/connection.js', async (original) => ({
  ...(await original<object>()),
  getClient: () => fixture.pool.connect(),
}));
beforeEach(async () => {
  fixture = await workspaceTestDatabase([ws, other]);
});
afterEach(async () => {
  await fixture?.close();
});
it('旧库可读取和运行，迁移可重放，运行中和失败回执可独立读取，重试保留独立记录', async () => {
  const db = fixture.pool;
  const list = (workspace: string) => readRuns(db, workspace, { days: 7, limit: 10, offset: 0 });
  expect(await list(ws)).toMatchObject({ tracking: false, runs: [] });
  const work = vi.fn(async () => ({ processed: 3 }));
  await recordRun(ws, 'quality_check', work, (r) => r);
  expect(work).toHaveBeenCalledTimes(1);
  const ddl = readFileSync('src/modules/content-library/migrations/028-content-pipeline-runs.sql', 'utf8');
  await db.query(ddl);
  await db.query(ddl);
  await recordRun(other, 'quality_check', work, (r) => r);
  const error = Error('sensitive document text');
  await expect(
    recordRun(
      ws,
      'archive_import',
      async () => {
        expect((await list(ws)).runs).toMatchObject([
          { task: 'archive_import', status: 'running', finishedAt: null },
        ]);
        throw error;
      },
      () => ({}),
    ),
  ).rejects.toBe(error);
  await recordRun(ws, 'archive_import', work, (r) => r);
  const data = await list(ws);
  expect(data.runs).toMatchObject([
    { status: 'succeeded', counts: { processed: 3 } },
    { status: 'failed', counts: {} },
  ]);
  expect(data.runs[1].finishedAt).toBeTruthy();
  expect(JSON.stringify(data)).not.toContain(error.message);
  const client = await db.connect(),
    role = 'receipt_' + ws.replaceAll('-', '');
  try {
    await client.query('BEGIN');
    await client.query('CREATE ROLE ' + role + ' NOLOGIN NOSUPERUSER NOBYPASSRLS');
    await client.query('GRANT USAGE ON SCHEMA ' + fixture.schema + ' TO ' + role);
    await client.query('GRANT SELECT, INSERT, UPDATE ON content_pipeline_runs TO ' + role);
    await client.query('SET LOCAL ROLE ' + role);
    await client.query("SELECT set_config('app.workspace_id',$1,true)", [ws]);
    expect(
      (await client.query('SELECT workspace_id FROM content_pipeline_runs')).rows.map((r) => r.workspace_id),
    ).toEqual([ws, ws]);
    expect(
      (await client.query("UPDATE content_pipeline_runs SET counts='{}' WHERE workspace_id=$1", [other]))
        .rowCount,
    ).toBe(0);
    await expect(
      client.query("INSERT INTO content_pipeline_runs(workspace_id,task) VALUES($1,'quality_check')", [other]),
    ).rejects.toMatchObject({ code: '42501' });
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});
it('归档预演不写回执，正式导入校验失败整批回滚，重试提交后记录真实计数', async () => {
  const db = fixture.pool,
    sha = 'c'.repeat(64);
  await db.query(`ALTER TABLE workspaces ADD COLUMN slug text;
   CREATE TABLE assets(id text,workspace_id uuid,document_sha256 text,is_deleted boolean,confidentiality text,signal_tier text,metadata jsonb,PRIMARY KEY(workspace_id,id));
   CREATE TABLE archive_raw_records(id uuid DEFAULT gen_random_uuid(),sha256 text,text_sha256 text,title text,original_filename text,extracted_text text,source_domain text,source_channel text,source_path text,document_id text,document_date date,signal_score numeric,signal_tier text,confidential boolean,confidentiality_reasons text[],document_enrichment jsonb,updated_at timestamptz DEFAULT now(),extraction_status text)`);
  await db.query(readFileSync('src/modules/content-library/migrations/018-archive-imports.sql', 'utf8'));
  await db.query(readFileSync('src/modules/content-library/migrations/035-archive-settings.sql', 'utf8'));
  await db.query(readFileSync('src/modules/content-library/migrations/028-content-pipeline-runs.sql', 'utf8'));
  await db.query("UPDATE workspaces SET slug='default' WHERE id=$1", [ws]);
  await db.query("INSERT INTO assets VALUES('existing',$1,$2,false,'public','high','{}')", [ws, sha]);
  await db.query(
    "INSERT INTO archive_raw_records(sha256,text_sha256,title,original_filename,extracted_text,source_domain,signal_tier,extraction_status) VALUES($1,$1,'sample','sample.md','sample','98wiki','high','success')",
    [sha],
  );
  const count = async () =>
    (await db.query('SELECT count(*)::int AS n FROM content_pipeline_runs WHERE workspace_id=$1', [ws])).rows[0]
      .n;
  const before = await count(),
    dir = await mkdtemp(join(tmpdir(), 'archive-test-')),
    holds = join(dir, 'holds.json');
  async function run(...flags: string[]) {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        '--import',
        './node_modules/tsx/dist/esm/index.mjs',
        'src/scripts/archive-import.ts',
        '--source',
        '98wiki',
        '--holds',
        holds,
        ...flags,
      ],
      { env: fixture.cliEnv },
    );
    return JSON.parse(stdout);
  }
  try {
    await writeFile(holds, JSON.stringify(['f'.repeat(64)]));
    const preview = await run();
    expect(await count()).toBe(before);
    await expect(run('--apply', '--expect-preview', 'stale')).rejects.toThrow('整批回滚');
    expect((await db.query('SELECT * FROM content_archive_imports')).rows).toHaveLength(0);
    expect((await run('--apply', '--expect-preview', preview.fingerprint)).duplicates).toBe(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  expect(await count()).toBe(before + 2);
  const history = await readRuns(db, ws, {
    task: 'archive_import',
    status: 'succeeded',
    days: 1,
    limit: 1,
    offset: 0,
  });
  expect(history.runs[0].counts).toEqual({ created: 0, duplicates: 1, held: 0, refreshed: 0, belowTier: 0, failed: 0 });
});
it('任务筛选和分页独立于每日结果与文档回执，忽略外区及错误消费者', async () => {
  const db = fixture.pool;
  await db.query(readFileSync('src/modules/content-library/migrations/028-content-pipeline-runs.sql', 'utf8'));
  await db.query(`CREATE TABLE content_qc_daily(workspace_id uuid,day date,status text,overall numeric,computed_at timestamptz DEFAULT now());
 CREATE TABLE kernel_outbox(id uuid,workspace_id uuid,type text);
 CREATE TABLE kernel_outbox_consumed(event_id uuid,workspace_id uuid,consumer text,consumed_at timestamptz DEFAULT now())`);
  for (const tenant of [ws, other]) {
    const event = randomUUID();
    await db.query(
      "INSERT INTO content_qc_daily(workspace_id,day,status,overall) VALUES($1,current_date,'ok',7)",
      [tenant],
    );
    await db.query("INSERT INTO kernel_outbox VALUES($1,$2,'doc.ingested')", [event, tenant]);
    await db.query(
      "INSERT INTO kernel_outbox_consumed(event_id,workspace_id,consumer) VALUES($1,$2,'content-library.document-l1'),($1,$2,'other')",
      [event, tenant],
    );
  }
  await recordRun(
    ws,
    'self_heal',
    async () => ({ errors: 1, changed: 2 }),
    (r) => r,
  );
  const history = await readRuns(db, ws, {
    days: 1,
    task: 'self_heal',
    status: 'partial',
    offset: 1,
    limit: 5,
  });
  expect(history).toMatchObject({ tracking: true, runs: [], total: 1, receipts: [{ count: 1 }] });
  expect(history.latest.find((r) => r.task === 'self_heal')).toMatchObject({
    counts: { errors: 1, changed: 2 },
  });
  expect(history.daily).toHaveLength(1);
  await expect(
    db.query("INSERT INTO content_pipeline_runs(workspace_id,task,counts) VALUES($1,'archive_import',$2)", [
      ws,
      { secret: 'raw content' },
    ]),
  ).rejects.toMatchObject({ code: '23514' });
});
