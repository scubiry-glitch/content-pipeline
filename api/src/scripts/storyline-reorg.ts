// 故事线重整（ADR-006 阶段 2a）：手动跑一次。
// 缺省只读预演（只算差异，不写库）；--apply 正式写成员快照与变更日志，并记运行回执。
// 用法：npx tsx src/scripts/storyline-reorg.ts --workspace default [--apply] [--events 20]
import 'dotenv/config';
import { parseArgs } from 'node:util';
import { closePool, getClient } from '../db/connection.js';
import { runRecordedReorg, runStorylineReorg, type ReorgResult } from '../modules/content-library/storylines/reorgJob.js';

function print(workspace: string, r: ReorgResult, preview: boolean, shown: number) {
  console.log(JSON.stringify({ preview, workspace, baseline: r.baseline, counts: r.counts }));
  if (r.baseline) console.log(preview ? '（尚无快照：正式运行将只建立基线，不产生变更日志）' : '（已建立基线）');
  for (const e of r.events.slice(0, shown)) {
    const member = e.kind ? ` ${e.kind}:${e.id}` : '';
    const from = e.fromLineLabel ? ` ← ${e.fromLineLabel}` : '';
    console.log(`  ${e.event.padEnd(13)} [${e.reason}] ${e.lineLabel}${from}${member}`);
  }
  if (r.events.length > shown) console.log(`  …另有 ${r.events.length - shown} 条`);
}

async function main() {
  const { values } = parseArgs({
    options: { workspace: { type: 'string' }, apply: { type: 'boolean' }, events: { type: 'string' } },
  });
  if (!values.workspace) throw new Error('请指定 --workspace <工作区 slug>');
  const shown = Number(values.events ?? 20);
  const client = await getClient();
  let workspaceId: string;
  let discard = true;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const found = await client.query('SELECT id::text AS id FROM workspaces WHERE slug=$1', [values.workspace]);
    if (!found.rowCount) throw new Error('工作区不存在');
    workspaceId = found.rows[0].id;
    if (!values.apply) {
      await client.query("SELECT set_config('app.workspace_id',$1,true)", [workspaceId]);
      const preview = await runStorylineReorg(client, workspaceId, { trigger: 'cli', apply: false });
      await client.query('COMMIT');
      discard = false;
      print(values.workspace, preview, true, shown);
      return;
    }
    await client.query('COMMIT');
    discard = false;
  } finally {
    client.release(discard);
  }
  print(values.workspace, await runRecordedReorg(workspaceId, 'cli'), false, shown);
}
main().finally(closePool).catch((error) => { console.error(error.message); process.exitCode = 1; });
