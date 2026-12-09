import dotenv from 'dotenv';
dotenv.config();
import { query, closePool } from '../db/connection.js';
const API = 'http://localhost:3000/api/v1';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const IDS = ['e849ce66-f9a9-41b6-a963-bd9a32b4ad2b', '5bee7327-3d1b-4e65-9cbe-b0a6012535a5', 'f846d7f2-537f-4051-8f4b-c62d958920d3', '50ecf0a0-8c2f-4f38-b4ef-ecaa64d4eeee'];
for (let i = 0; i < IDS.length; i++) {
  const mid = IDS[i];
  const resp = await fetch(`${API}/meeting-notes/runs`, {
    method: 'POST', headers: { 'X-API-Key': 'dev-api-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: { kind: 'meeting', id: mid }, axis: 'all', mode: 'claude-cli', triggeredBy: 'gold-standard' }),
  });
  const j: any = await resp.json();
  const runId = j?.runId;
  if (!runId) { console.log(`[${i + 1}/4] ${mid.slice(0, 8)} 创建失败: ${JSON.stringify(j).slice(0, 80)}`); continue; }
  // 释放 target_worker 让本地跑
  await query(`UPDATE mn_runs SET target_worker = NULL WHERE id::text = $1`, [runId]);
  console.log(`[${i + 1}/4] ${mid.slice(0, 8)} run=${runId.slice(0, 8)} 串行跑…`);
  const t0 = Date.now();
  let state = 'queued';
  while (Date.now() - t0 < 20 * 60 * 1000) {
    await sleep(30000);
    const r = await query(`SELECT state FROM mn_runs WHERE id::text = $1`, [runId]);
    state = r.rows[0]?.state ?? '?';
    if (['succeeded', 'failed', 'cancelled'].includes(state)) break;
  }
  console.log(`[${i + 1}/4] ${mid.slice(0, 8)} → ${state}（${Math.round((Date.now() - t0) / 60000)}min）`);
  if (state !== 'succeeded') {
    const e = await query(`SELECT error_message FROM mn_runs WHERE id::text = $1`, [runId]);
    console.log(`   err: ${(e.rows[0]?.error_message ?? '').slice(0, 120)}`);
  }
  await sleep(5000);
}
await closePool();
