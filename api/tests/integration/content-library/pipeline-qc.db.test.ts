import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import { getClient } from '../../../src/db/connection.js';
import { listQcDaily, qcDay, runPipelineQcForWorkspace } from '../../../src/modules/content-library/qc/runner.js';

let tx: PoolClient;
beforeEach(async () => { tx = await getClient(); await tx.query('BEGIN'); });
afterEach(async () => { await tx.query('ROLLBACK'); tx.release(); });

it('真实库：一个新工作区只算自己的数据，同一天重复运行覆盖当天记录', async () => {
  const ws = randomUUID();
  await tx.query(`INSERT INTO workspaces(id, name, slug, owner_id) SELECT $1, 'qc-test', $2, owner_id FROM workspaces WHERE owner_id IS NOT NULL LIMIT 1`, [ws, `qc-${ws.slice(0, 8)}`]);
  const docA = randomUUID();
  const docB = randomUUID();
  await tx.query(`INSERT INTO assets(id, title, content, content_type, workspace_id) VALUES ($1,'有事实','x','txt',$3), ($2,'无事实','x','txt',$3)`, [docA, docB, ws]);
  await tx.query(`INSERT INTO content_facts(asset_id, subject, predicate, object, confidence, is_current) VALUES ($1,'a','b','c',0.9,true)`, [docA]);

  const now = new Date('2026-12-07T01:00:00Z');
  const card = await runPipelineQcForWorkspace(tx, ws, now);
  const byKey = Object.fromEntries(card.dimensions.map((d) => [d.key, d]));
  expect(byKey.document_structuring).toMatchObject({ value: 0.5, status: 'warn' });
  expect(byKey.run_success.status).toBe('na');
  expect(byKey.storyline_integrity.status).toBe('na');
  // 新工作区：没有承诺 / 人名 / CEO 运行 → 新维度均为 na，不拉低总分
  for (const k of ['commitment_overdue', 'commitment_unowned', 'mention_backlog', 'ceo_room_freshness']) {
    expect(byKey[k].status).toBe('na');
  }
  expect(card.day).toBe(qcDay(now));

  await tx.query(`INSERT INTO content_facts(asset_id, subject, predicate, object, confidence, is_current) VALUES ($1,'d','e','f',0.9,true)`, [docB]);
  await runPipelineQcForWorkspace(tx, ws, now);
  const rows = await listQcDaily(tx, ws);
  expect(rows).toHaveLength(1);
  const doc = rows[0].dimensions.find((d: any) => d.key === 'document_structuring');
  expect(doc).toMatchObject({ value: 1, status: 'ok' });
});
