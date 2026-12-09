/**
 * pnpm db:migrate [status|probe|baseline|apply] [--force v1,v2] [--json]
 *
 *   status    （默认，只读）账本对比：已登记 / 待执行 / 历史缺口 / 孤儿
 *   probe     （只读）对未登记的文件逐个探测，输出 已应用 / 未应用 / 部分 / 看不出
 *   baseline  首次登记：探测为"已应用"的 + --force 点名的，登记为 baseline，不执行
 *   apply     执行账本最后一条之后的新文件；校验和不一致时拒绝
 *
 * 见 api/src/db/migrate.ts 与 database/MIGRATIONS.md。
 */
import 'dotenv/config';
import { getClient } from '../db/connection.js';
import { apply, baseline, loadMigrations, status, type ProbeResult } from '../db/migrate.js';

const args = process.argv.slice(2);
const cmd = args.find((a) => !a.startsWith('--')) ?? 'status';
const json = args.includes('--json');
const forceArg = args.indexOf('--force');
const force = forceArg >= 0 ? (args[forceArg + 1] ?? '').split(',').filter(Boolean) : [];

const STATUS_ZH: Record<ProbeResult['status'], string> = {
  applied: '已应用',
  missing: '未应用',
  partial: '部分',
  unknown: '看不出',
};

function printProbes(probes: ProbeResult[]) {
  for (const s of ['applied', 'partial', 'missing', 'unknown'] as const) {
    const group = probes.filter((p) => p.status === s);
    if (!group.length) continue;
    console.log(`\n## ${STATUS_ZH[s]}（${group.length}）`);
    for (const p of group) {
      const flag = p.destructive ? ' ⚠️含DROP/DELETE/UPDATE' : '';
      const miss = p.absent.length ? `  缺：${p.absent.slice(0, 4).join('; ')}${p.absent.length > 4 ? ` …共${p.absent.length}` : ''}` : '';
      console.log(`- ${p.version}${flag}${miss}`);
    }
  }
}

async function main() {
  const files = loadMigrations();
  const client = await getClient();
  try {
    if (cmd === 'status') {
      const plan = await status(client, files);
      if (json) return console.log(JSON.stringify({ ...plan, pending: plan.pending.map((f) => f.version), gaps: plan.gaps.map((f) => f.version) }));
      console.log(`目录 ${files.length} 个，已登记 ${plan.registered}`);
      console.log(`待执行 ${plan.pending.length}：${plan.pending.map((f) => f.version).join(', ') || '无'}`);
      console.log(`历史缺口 ${plan.gaps.length}（不会自动执行）：${plan.gaps.map((f) => f.version).join(', ') || '无'}`);
      if (plan.orphans.length) console.log(`账本有、目录无：${plan.orphans.join(', ')}`);
    } else if (cmd === 'probe' || cmd === 'baseline') {
      const r = await baseline(client, files, { force, dryRun: cmd === 'probe' });
      if (json) return console.log(JSON.stringify(r));
      printProbes(r.probes);
      console.log(`\n${cmd === 'probe' ? '若执行 baseline 将登记' : '已登记'} ${r.recorded.length} 个；留给人决定 ${r.skipped.length} 个`);
    } else if (cmd === 'apply') {
      const r = await apply(client, files);
      if (json) return console.log(JSON.stringify({ executed: r.executed, gaps: r.gaps.map((f) => f.version) }));
      console.log(`执行 ${r.executed.length} 个：${r.executed.join(', ') || '无'}`);
      if (r.gaps.length) console.log(`历史缺口 ${r.gaps.length}（未执行）：${r.gaps.map((f) => f.version).join(', ')}`);
    } else {
      throw new Error(`未知命令 ${cmd}；可用 status | probe | baseline | apply`);
    }
  } finally {
    client.release();
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
