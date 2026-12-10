import 'dotenv/config';
import { hostname } from 'node:os';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import { getClient } from '../../../src/db/connection.js';

// 领任务时写 apiHost/apiPid；启动孤儿清理只清本机 run，不误杀另一台机器正在跑的 run
let tx: PoolClient;
beforeEach(async () => { tx = await getClient(); await tx.query('BEGIN'); });
afterEach(async () => { await tx.query('ROLLBACK'); tx.release(); });

it('reapPriorOrphans 只清本机（apiHost 相同）且执行进程已不在的 running run', async () => {
  const { RunEngine } = await import('../../../src/modules/meeting-notes/runs/runEngine.js');
  const mk = async (meta: object) => (await tx.query(
    `INSERT INTO mn_runs (scope_kind, axis, state, triggered_by, started_at, metadata)
     VALUES ('library', 'all', 'running', 'manual', NOW() - interval '10 minutes', $1::jsonb) RETURNING id::text`, [JSON.stringify(meta)])).rows[0].id as string;
  const mine = await mk({ apiHost: hostname(), apiPid: 99999999 }); // 超出取值范围的进程号：不存在这样的进程
  const other = await mk({ apiHost: 'laptop-elsewhere.local', apiPid: 2 });
  // 同机另一个进程仍在执行（这里用测试进程自己的进程号代替）
  const alive = await mk({ apiHost: hostname(), apiPid: process.pid });
  const engine: any = Object.create(RunEngine.prototype);
  engine.deps = { db: tx, eventBus: { publish: async () => undefined } };
  engine.processStartedAt = new Date();
  const r = await engine.reapPriorOrphans();
  expect(r.ids).toEqual([mine]);
  expect(r.ids).not.toContain(other);
  expect(r.ids).not.toContain(alive);
  const st = await tx.query(`SELECT id::text, state FROM mn_runs WHERE id = ANY($1::uuid[])`, [[mine, other, alive]]);
  expect(Object.fromEntries(st.rows.map((x) => [x.id, x.state]))).toEqual({ [mine]: 'failed', [other]: 'running', [alive]: 'running' });
});

it('领任务（claim）写入 apiHost / apiPid', async () => {
  const src = (await import('node:fs')).readFileSync('src/modules/meeting-notes/runs/runEngine.ts', 'utf8');
  expect(src).toMatch(/jsonb_build_object\('apiHost', \$3::text, 'apiPid', \$4::int\)/);
});
