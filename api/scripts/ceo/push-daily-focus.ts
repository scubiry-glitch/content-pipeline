#!/usr/bin/env tsx
// api/scripts/ceo/push-daily-focus.ts
// 定时任务 / 手动触发脚本：生成今日焦点并经由 kernel/egress 门禁 + kernel_outbox 推送到飞书群（ADR-006 P3.3）
// 用法：npx tsx scripts/ceo/push-daily-focus.ts [--workspace <uuid>] [--chat <oc_xxx>] [--dry-run]

import 'dotenv/config';
import { withWorkspaceTx } from '../../src/kernel/workspace/index.js';
import { query } from '../../src/db/connection.js';
import { getPlanningBundle, pushDailyFocusToFeishu } from '../../src/modules/ceo/index.js';

async function main() {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const idx = args.indexOf(name);
    return idx >= 0 ? args[idx + 1] : undefined;
  };
  const dryRun = args.includes('--dry-run');
  const workspaceId = flag('--workspace') || process.env.CEO_DAILY_PUSH_WORKSPACE_ID || '61307c1b-f493-45d2-803d-1250ad26c14c';
  // 未显式给 --chat 时按工作区绑定解析目的地（CEO_DAILY_PUSH_BINDINGS / DB defaultRef），
  // 例：99wiki 工作区 → 99wiki-daily → oc_3320…
  const chatId = flag('--chat');

  const db = { query };
  const bundle = await withWorkspaceTx(workspaceId, client => getPlanningBundle(client, workspaceId, { forceRefresh: true }));

  const res = await pushDailyFocusToFeishu(db, {
    workspaceId,
    bundle,
    ...(chatId ? { chatId } : { boundDestinationsOnly: true }),
    useLarkCli: true,
    dryRun,
    actorId: 'scheduler:p3.3',
    appBaseUrl: process.env.APP_BASE_URL || 'http://localhost:5173',
    publishToOutbox: true,
  });

  console.log(
    JSON.stringify(
      {
        mode: res.mode,
        destination: res.destination,
        delivered: res.delivered,
        messageId: res.messageId ?? null,
        gate: res.gate,
        focusCount: bundle.dailyFocus.length,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

main().catch((err) => {
  console.error('[push-daily-focus] failed:', err?.message || err);
  process.exit(1);
});
