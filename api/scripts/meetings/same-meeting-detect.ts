// 识别“其实是同一场会议”的多份文档（重复导入 / 分段 / 同一录音的不同转写 / 逐字稿 + 纪要），写 mn_meeting_same_as。
// 确定性规则，无 LLM。不改动、不隐藏原文档，只影响跨会议计数（故事线、因果）。
//
//   npx tsx scripts/meetings/same-meeting-detect.ts --workspace <id|all>             # 只打印（dry-run）
//   npx tsx scripts/meetings/same-meeting-detect.ts --workspace <id|all> --execute   # 写入（auto 行整体替换，manual 行保留）
import 'dotenv/config';
import { query } from '../../src/db/connection.js';
import { refreshSameMeetings } from '../../src/modules/meeting-notes/dedupe/sameMeetingRepository.js';

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const target = arg('workspace');
const execute = process.argv.includes('--execute');

async function main() {
  if (!target) throw new Error('--workspace <id|all> is required');
  const wsIds = target === 'all'
    ? (await query(`SELECT DISTINCT workspace_id::text AS id FROM assets WHERE workspace_id IS NOT NULL`)).rows.map((r: any) => r.id)
    : [target];
  for (const ws of wsIds) {
    const res = await refreshSameMeetings({ query } as any, ws, { execute });
    if (res.detected.length === 0 && !execute) continue;
    const byReason: Record<string, number> = {};
    for (const d of res.detected) byReason[d.reason] = (byReason[d.reason] ?? 0) + 1;
    console.log(`${ws}：${res.meetings} 份会议文档，${res.detected.length} 份归到同一场 ${JSON.stringify(byReason)}${execute ? `；写入 ${res.written}，删除过期 ${res.removed}` : ''}`);
  }
  if (!execute) console.log('\n(dry-run) 加 --execute 写入');
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
