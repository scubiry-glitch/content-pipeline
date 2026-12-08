import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';

/** Committed transactions in a disposable schema allow real lock contention and replay. */
export async function modelJobDatabase(ids: string[]) {
  const schema = 'job_test_' + randomUUID().replaceAll('-', '');
  const url = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : undefined;
  if (url) url.pathname = '/postgres';
  const config: pg.PoolConfig = url ? { connectionString: url.toString() } : {
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT ?? 5432), user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, database: 'postgres',
  };
  const admin = new pg.Pool(config);
  const pool = new pg.Pool({ ...config, options: '-c search_path=' + schema + ',pg_catalog' });
  let created = false;
  const close = async () => {
    await pool.end();
    try {
      if (created) await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally {
      await admin.end();
    }
  };
  try {
    const actual = await admin.query('SELECT current_database() AS name');
    if (actual.rows[0].name !== 'postgres') throw new Error('Expected isolated model test database');
    await admin.query('CREATE SCHEMA ' + schema);
    created = true;
    const active = await pool.query('SELECT current_schema() AS name');
    if (active.rows[0].name !== schema) throw new Error('Unexpected model test search path');
    await pool.query("CREATE TABLE workspaces(id uuid PRIMARY KEY, settings jsonb NOT NULL DEFAULT '{}')");
    await pool.query('INSERT INTO workspaces(id) SELECT unnest($1::uuid[])', [ids]);
    const ddl = readFileSync('src/modules/content-library/migrations/023-model-jobs.sql', 'utf8');
    await pool.query(ddl);
    await pool.query(ddl);
    return { pool, close, schema };
  } catch (error) {
    await close();
    throw error;
  }
}
