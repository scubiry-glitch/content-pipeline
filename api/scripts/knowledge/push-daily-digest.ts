#!/usr/bin/env tsx
// api/scripts/knowledge/push-daily-digest.ts
// 定时任务 / 手动触发脚本：知识看板每日速览（昨日信号三分类：高热 / 遗忘事项 / 内在矛盾）
// 经 kernel/egress 门禁 + kernel_outbox 推送到飞书群（与 CEO 每日焦点同一外发管线，ADR-006 P3.3）
//
// 默认多工作区模式：遍历所有绑定了日报目的地（CEO_DAILY_PUSH_BINDINGS）的工作区，
// 各自推送到自己的绑定群（例：Default → oc_90fe…，99wiki → 99wiki-daily → oc_3320…）。
// 单工作区模式：--workspace <uuid>（按绑定解析目的地）或 --chat <oc_xxx>（直发指定群）。
// 用法：npx tsx scripts/knowledge/push-daily-digest.ts [--workspace <uuid>] [--chat <oc_xxx>] [--dry-run]

import 'dotenv/config';
import { query } from '../../src/db/connection.js';
import { boundDestinations } from '../../src/modules/ceo/planning/dailyPushSettings.js';
import { getKnowledgeDailyDigest } from '../../src/modules/content-library/index.js';
import {
  pushKnowledgeDigestToFeishu,
  resolveDigestDestination,
} from '../../src/modules/ceo/planning/kbDigestPush.js';

const DEFAULT_WORKSPACE_ID = '61307c1b-f493-45d2-803d-1250ad26c14c';

async function main() {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const idx = args.indexOf(name);
    return idx >= 0 ? args[idx + 1] : undefined;
  };
  const dryRun = args.includes('--dry-run');
  const chatId = flag('--chat');
  const workspaceArg = flag('--workspace');
  const db = { query };

  // 选工作区：单工作区模式（--workspace / --chat）或全部绑定工作区
  let workspaceIds: string[];
  if (workspaceArg || chatId) {
    workspaceIds = [workspaceArg || DEFAULT_WORKSPACE_ID];
  } else {
    const wsRes = await query(`SELECT id::text FROM workspaces WHERE is_shared IS NOT TRUE LIMIT 50`);
    workspaceIds = (wsRes.rows as Array<{ id: string }>).map((r) => r.id).filter((id) => boundDestinations(id).size > 0);
    if (workspaceIds.length === 0) {
      // 没有任何绑定时退回默认工作区（走环境变量 chatId / dry-run）
      workspaceIds = [process.env.KB_DAILY_PUSH_WORKSPACE_ID || process.env.CEO_DAILY_PUSH_WORKSPACE_ID || DEFAULT_WORKSPACE_ID];
    }
  }

  const results: Array<Record<string, unknown>> = [];
  for (const workspaceId of workspaceIds) {
    const digest = await getKnowledgeDailyDigest(db, workspaceId);
    const dest = await resolveDigestDestination(db, workspaceId, chatId);
    if (!dest && !dryRun) {
      results.push({ workspaceId, workspaceName: null, skipped: '当前工作区未配置日报目的地' });
      continue;
    }
    const res = await pushKnowledgeDigestToFeishu(db, {
      workspaceId,
      digest,
      chatId: dest?.chatId ?? chatId ?? null,
      useLarkCli: true,
      dryRun,
      actorId: 'scheduler:kb-digest',
      appBaseUrl: process.env.APP_PUBLIC_BASE_URL ?? (process.env.APP_BASE_URL || 'http://localhost:5173'),
      publishToOutbox: true,
    });
    results.push({
      workspaceId,
      destination: res.destination,
      mode: res.mode,
      delivered: res.delivered,
      messageId: res.messageId ?? null,
      gate: { decision: res.gate.decision, highestConfidentiality: res.gate.highestConfidentiality, auditId: res.gate.auditId },
      lineCount: digest.lineCount,
      buckets: res.buckets,
    });
  }

  console.log(JSON.stringify(results, null, 2));
  process.exit(0);
}

main().catch((err) => {
  console.error('[push-daily-digest] failed:', err?.message || err);
  process.exit(1);
});
