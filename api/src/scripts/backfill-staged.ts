// backfill-staged.ts — ADR-005 G4.4 · 历史会议回填（§8「一键 / 手动」档）
//
// 默认 dry-run：只打印目标会议、调用数 / token / 成本预估，不调用 LLM、不写库。加 --execute 才执行。
// 必须给 --workspace、--mode、--limit（≤50），不会对全量数据执行。逻辑见 runs/staged/backfill.ts。
//
// 用法（在 api/ 下）：
//   npx tsx src/scripts/backfill-staged.ts --mode l1 --workspace <uuid> --limit 5                 # 预估
//   npx tsx src/scripts/backfill-staged.ts --mode l1 --workspace <uuid> --scope <uuid> --limit 5 --execute
//   npx tsx src/scripts/backfill-staged.ts --mode stage2 --workspace <uuid> --since 2026-01-01 --limit 20 --execute
//   npx tsx src/scripts/backfill-staged.ts --mode l3 --workspace <uuid> --limit 50 --execute     # 纯 SQL，无 LLM
//
// 档位：
//   l1      staged 全流程重跑（Stage 0–5）；默认跳过已用当前 Stage 1 prompt 版本跑过的会议（--force 不跳过）；
//           默认关闭补导入重放（--replay 打开）；--wiki-root <dir> 才写 wiki（默认不写）
//   stage2  只重放 Stage 2（保留 L1），会议须已有 staged 节点；在 workspace 串行锁内、按日期升序
//   l3      refreshWorkspace + 对目标会议传播 relation.changed（scope / CEO dirty），不调用 LLM
//
// 其他参数：--meetings id1,id2  --since / --until <日期>  --batch-size 3  --sleep-ms 2000
//           --batch-pause-ms 15000  --max-tokens <n>（默认预估 × 1.5）  --out <report.json>
// 单价：MN_BACKFILL_PRICE_IN_PER_M / MN_BACKFILL_PRICE_OUT_PER_M / MN_BACKFILL_CURRENCY；
//       MN_BACKFILL_TOKENS_PER_CHAR（默认 0.75）

import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { query, closePool } from '../db/connection.js';
import { initLLMRouter } from '../providers/index.js';
import { createPipelineDeps, createPipelineDBAdapter } from '../modules/meeting-notes/adapters/pipeline.js';
import { parseBackfillArgs, runBackfill, renderBackfillPlan } from '../modules/meeting-notes/runs/staged/backfill.js';

async function main(): Promise<void> {
  const opts = parseBackfillArgs(process.argv.slice(2));
  if (opts.execute && opts.mode !== 'l3') initLLMRouter();
  const deps = createPipelineDeps({
    db: createPipelineDBAdapter(query),
    experts: { invoke: async () => ({ success: false, error: 'backfill-stub' }) } as any,
    expertApplication: { resolveForMeetingKind: () => null, shouldSkipExpertAnalysis: () => false } as any,
  });
  // 脚本里没有注册传播监听：去掉 eventBus，由回填执行器同步调用 propagateRelationChange
  (deps as any).eventBus = undefined;

  const report = await runBackfill(deps, opts, { log: (m) => console.log(m) });
  console.log(renderBackfillPlan({ ...report, execute: opts.execute }));
  if (!opts.execute) {
    console.log('\n（dry-run）确认无误后加 --execute 执行。');
    return;
  }
  const ok = report.results.filter((r) => r.ok).length;
  const failed = report.results.filter((r) => !r.ok && !r.skipped).length;
  const skipped = report.results.filter((r) => r.skipped).length;
  console.log(
    `\n完成：成功 ${ok} / 失败 ${failed} / 未执行 ${skipped}；实际调用 ${report.usage.calls} 次，` +
      `输入 ${report.usage.inputTokens} / 输出 ${report.usage.outputTokens} token` +
      (report.stoppedReason ? `；提前停止：${report.stoppedReason}` : ''),
  );
  for (const r of report.results.filter((x) => x.error)) console.log(`  ✗ ${r.meetingId}: ${r.error}`);
  const a = process.argv.slice(2);
  const outIdx = a.indexOf('--out');
  if (outIdx >= 0 && a[outIdx + 1]) {
    writeFileSync(resolve(a[outIdx + 1]), JSON.stringify(report, null, 2));
    console.log(`报告：${resolve(a[outIdx + 1])}`);
  }
}

main()
  .catch((e) => {
    console.error('[backfill-staged] fatal:', (e as Error).message);
    process.exitCode = 1;
  })
  .finally(() => closePool().catch(() => {}));
