import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { createDispatch, requestReview } from '../../../src/kernel/operations/dispatch.js';
import { RunQueue } from '../../../src/modules/meeting-notes/runs/runQueue.js';

it('elects one public worker, yields to meetings, recovers stale capacity and consumes each review once', async () => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await db.connect();
  try {
    await db.query('BEGIN');
    const schema = 'dispatch_' + randomUUID().replaceAll('-', '');
    await db.query(
      'CREATE SCHEMA ' +
        schema +
        '; SET LOCAL search_path=' +
        schema +
        '; CREATE TABLE workspaces(id uuid PRIMARY KEY)',
    );
    const ws = randomUUID();
    await db.query('INSERT INTO workspaces VALUES ($1)', [ws]);
    await db.query("SELECT set_config('app.workspace_id',$1,true)", [ws]);
    const sql = readFileSync('src/modules/content-library/migrations/039-dispatch.sql', 'utf8');
    await db.query(sql);
    await db.query(sql);
    const query = (sql: string, args?: any[]) => db.query(sql, args);
    const tx = async <T>(id: string, fn: (client: { query: typeof query }) => Promise<T>) => {
      expect(id).toBe(ws);
      return fn({ query });
    };
    const slots = new RunQueue(1);
    const local = createDispatch({
      query,
      tx,
      worker: 'laptop-worker',
      slots,
      features: ['meeting', 'review', 'document'],
    });
    const cloud = createDispatch({ query, tx, worker: 'volcano-beijing', features: ['document'] });
    try {
      await Promise.all([local.tick(), cloud.tick()]);
      let n = 0;
      const work = async () => {
        n++;
      };
      expect(await local.run(ws, 'document', work)).toBe(false);
      expect(await cloud.run(ws, 'document', work)).toBe(true);
      expect(await cloud.run(ws, 'review', work)).toBe(false);
      expect(await requestReview({ query }, ws)).toBe(true);
      expect(await local.run(ws, 'review', work)).toBe(true);
      expect(await local.run(ws, 'review', work)).toBe(false);
      await cloud.stop();
      await db.query(
        "UPDATE dispatch_workers SET heartbeat=now()-interval '100 seconds' WHERE workspace_id=$1 AND worker='volcano-beijing'",
        [ws],
      );
      const release = slots.reserveBackground()!;
      expect(await local.run(ws, 'document', work)).toBe(false);
      release();
      expect(await local.run(ws, 'document', work)).toBe(true);
      expect(n).toBe(3);
    } finally {
      await local.stop();
      await cloud.stop();
    }
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
});
