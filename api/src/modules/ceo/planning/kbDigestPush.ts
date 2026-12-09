// ceo/planning/kbDigestPush.ts —— 知识看板每日速览的飞书推送（CEO 侧胶水）
// 数据聚合在 content-library/ceoBridge/dailyDigest（App 2 内部），本文件只做目的地解析 + 出门禁 + 发送。
// 依赖方向：ceo -> content-library 仅经 index 公开接口（ADR-006 规则 1 / 规则 5）。

import { createHash } from 'node:crypto';
import {
  enforceEgressGate,
  publish as publishOutboxEvent,
  type EgressCheckResult,
  type EgressItem,
} from '../../../kernel/index.js';
import type { DatabaseAdapter } from '../types.js';
import { resolveWorkspaceName, sendViaLarkCli } from './feishuPush.js';
import { boundDestinations, readPushRefs, resolveDailyDestination } from './dailyPushSettings.js';
import {
  buildKnowledgeDailyDigestCard,
  collectDigestEgressItems,
  type KnowledgeDailyDigest,
} from '../../content-library/index.js';

export const KB_DAILY_DIGEST_PUSHED_EVENT = 'kb.daily_digest_pushed';

export class KnowledgeDigestPushError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/**
 * 按工作区解析日报目的地：显式 chatId 优先，其次绑定解析（环境 chatId 匹配 / DB override / DB default），
 * 兑底取该工作区的第一个绑定群。与 CEO 每日焦点共用 CEO_DAILY_PUSH_BINDINGS。
 */
export async function resolveDigestDestination(
  db: DatabaseAdapter,
  workspaceId: string,
  explicitChatId?: string | null,
): Promise<{ ref: string | null; chatId: string } | null> {
  if (explicitChatId) return { ref: null, chatId: explicitChatId };
  const local = boundDestinations(workspaceId);
  if (local.size === 0) return null;
  let refs: { overrideRef?: string | null; defaultRef?: string | null } = { overrideRef: null, defaultRef: null };
  try {
    refs = await readPushRefs(db, workspaceId);
  } catch {
    /* DB 不可用时只用环境匹配/首个绑定 */
  }
  const envChat = process.env.KB_FEISHU_DAILY_CHAT_ID ?? process.env.CEO_FEISHU_DAILY_CHAT_ID;
  // envChat 走 env 参数做绑定匹配（匹配不到再落到 override/default），不能作为显式请求目标
  const chosen =
    resolveDailyDestination(local, refs, {}, { chatId: envChat }) ?? null;
  if (chosen && 'chatId' in chosen.address && chosen.address.chatId) {
    return { ref: chosen.ref ?? null, chatId: chosen.address.chatId };
  }
  for (const [ref, addr] of local) {
    if ('chatId' in addr && addr.chatId) return { ref, chatId: addr.chatId };
  }
  return null;
}

export interface KnowledgeDigestPushOptions {
  workspaceId: string;
  digest: KnowledgeDailyDigest;
  chatId?: string | null;
  useLarkCli?: boolean;
  larkCliBin?: string;
  destinationLabel?: string | null;
  actorId?: string | null;
  dryRun?: boolean;
  appBaseUrl?: string | null;
  workspaceName?: string | null;
  larkCliRunner?: (args: { chatId: string; cardJson: string; idempotencyKey: string }) => Promise<{ messageId: string | null }>;
  publishToOutbox?: boolean;
}

export interface KnowledgeDigestPushResult {
  gate: EgressCheckResult;
  mode: 'lark_cli' | 'dry_run';
  destination: string;
  dryRun: boolean;
  delivered: boolean;
  messageId: string | null;
  card: Record<string, unknown>;
  buckets: { hot: number; forgotten: number; contradictions: number };
}

export async function pushKnowledgeDigestToFeishu(
  db: DatabaseAdapter,
  opts: KnowledgeDigestPushOptions,
): Promise<KnowledgeDigestPushResult> {
  const items = collectDigestEgressItems(opts.digest);
  const chatId = (opts.chatId ?? process.env.KB_FEISHU_DAILY_CHAT_ID ?? process.env.CEO_FEISHU_DAILY_CHAT_ID ?? '').trim();
  const useLarkCli = opts.useLarkCli ?? true;
  const mode: 'lark_cli' | 'dry_run' = opts.dryRun || !(chatId && useLarkCli) ? 'dry_run' : 'lark_cli';
  if (mode === 'dry_run' && !opts.dryRun) {
    throw new KnowledgeDigestPushError(409, '缺少飞书目的地（--chat 或 KB_FEISHU_DAILY_CHAT_ID / CEO_FEISHU_DAILY_CHAT_ID）');
  }
  const destination = opts.destinationLabel || (chatId ? `feishu:chat:${chatId}` : 'feishu:dry-run');
  const workspaceName = opts.workspaceName !== undefined ? opts.workspaceName : await resolveWorkspaceName(db, opts.workspaceId);
  const card = buildKnowledgeDailyDigestCard(opts.digest, {
    appBaseUrl: opts.appBaseUrl,
    workspaceName,
  });

  const payloadSummary = createHash('sha256')
    .update(
      JSON.stringify([
        opts.workspaceId,
        opts.actorId,
        { chatId },
        card,
        items.map((i) => [i.id, i.confidentiality]).sort(),
      ]),
    )
    .digest('hex');

  const { gate, result } = await enforceEgressGate(
    db,
    {
      workspaceId: opts.workspaceId,
      channel: 'feishu' as const,
      destination,
      items,
      payloadSummary,
      actorId: opts.actorId ?? null,
    },
    async () => {
      if (mode === 'dry_run') return { delivered: false, httpStatus: null, messageId: null };
      const cardJson = JSON.stringify(card.card ?? card);
      const idempotencyKey = `kb-daily-${opts.digest.generatedAt.slice(0, 10)}-${opts.workspaceId.slice(0, 8)}`;
      const res = opts.larkCliRunner
        ? await opts.larkCliRunner({ chatId, cardJson, idempotencyKey })
        : await sendViaLarkCli({
            bin: opts.larkCliBin || process.env.LARK_CLI_BIN || 'lark-cli',
            chatId,
            cardJson,
            idempotencyKey,
          });
      if (opts.publishToOutbox !== false) {
        await publishOutboxEvent(db, {
          workspaceId: opts.workspaceId,
          type: KB_DAILY_DIGEST_PUSHED_EVENT,
          payload: {
            mode,
            destination,
            messageId: res.messageId,
            buckets: {
              hot: opts.digest.hot.length,
              forgotten: opts.digest.forgotten.length,
              contradictions: opts.digest.contradictions.length,
            },
            highestConfidentiality: opts.digest.highestConfidentiality,
          },
        }).catch(() => {
          /* best effort */
        });
      }
      return { delivered: true, httpStatus: 200, messageId: res.messageId };
    },
  );

  return {
    gate,
    mode,
    destination,
    dryRun: mode === 'dry_run',
    delivered: result.delivered,
    messageId: result.messageId,
    card,
    buckets: {
      hot: opts.digest.hot.length,
      forgotten: opts.digest.forgotten.length,
      contradictions: opts.digest.contradictions.length,
    },
  };
}
