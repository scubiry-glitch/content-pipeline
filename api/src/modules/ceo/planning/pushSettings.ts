// api/src/modules/ceo/planning/pushSettings.ts
// A5.3 日报推送设置：Webhook 来源优先级（request_override > workspace_setting > env_default > none）与工作区配置持久化
import type { DatabaseAdapter } from '../types.js';

export interface WorkspacePushSettings {
  webhookUrl: string | null;
  chatId: string | null;
  enabled: boolean;
  updatedAt?: string | null;
}

export type PushDestinationSource = 'request_override' | 'workspace_setting' | 'env_default' | 'none';

export interface ResolvedPushDestination {
  source: PushDestinationSource;
  webhookUrl: string | null;
  chatId: string | null;
  enabled: boolean;
}

function cleanStr(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s || null;
}

/** 对 Webhook URL 做脱敏展示（隐藏路径中的密钥 token） */
export function maskWebhookUrl(url: string | null | undefined): string | null {
  const clean = cleanStr(url);
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    const tail = clean.length > 8 ? clean.slice(-4) : '****';
    return `${parsed.origin}/...${tail}`;
  } catch {
    return clean.length > 8 ? `...${clean.slice(-4)}` : '****';
  }
}

/**
 * 解析推送目标优先级：
 * 1. request_override（单次请求显式传入）
 * 2. workspace_setting（workspaces.settings.ceoDailyPush）
 * 3. env_default（CEO_FEISHU_DAILY_WEBHOOK_URL / CEO_FEISHU_DAILY_CHAT_ID）
 * 4. none（仅预演 dry_run）
 */
export function resolvePushDestination(
  request: { webhookUrl?: string | null; chatId?: string | null },
  workspace: Partial<WorkspacePushSettings>,
  env: { webhookUrl?: string | null; chatId?: string | null } = {
    webhookUrl: process.env.CEO_FEISHU_DAILY_WEBHOOK_URL ?? null,
    chatId: process.env.CEO_FEISHU_DAILY_CHAT_ID ?? null,
  },
): ResolvedPushDestination {
  const reqWebhook = cleanStr(request.webhookUrl);
  const reqChat = cleanStr(request.chatId);
  if (reqWebhook || reqChat) {
    return { source: 'request_override', webhookUrl: reqWebhook, chatId: reqChat, enabled: true };
  }

  const wsWebhook = cleanStr(workspace.webhookUrl);
  const wsChat = cleanStr(workspace.chatId);
  if (wsWebhook || wsChat) {
    return {
      source: 'workspace_setting',
      webhookUrl: wsWebhook,
      chatId: wsChat,
      enabled: workspace.enabled !== false,
    };
  }

  const envWebhook = cleanStr(env.webhookUrl);
  const envChat = cleanStr(env.chatId);
  if (envWebhook || envChat) {
    return { source: 'env_default', webhookUrl: envWebhook, chatId: envChat, enabled: true };
  }

  return { source: 'none', webhookUrl: null, chatId: null, enabled: false };
}

export async function readWorkspacePushSettings(
  db: DatabaseAdapter,
  workspaceId: string,
): Promise<WorkspacePushSettings> {
  const res = await db.query(`SELECT settings FROM workspaces WHERE id = $1::uuid`, [workspaceId]);
  return directSettings(res.rows[0]?.settings?.ceoDailyPush);
}

function directSettings(raw: Partial<WorkspacePushSettings> | null | undefined): WorkspacePushSettings {
  if (!raw || typeof raw !== 'object') {
    return { webhookUrl: null, chatId: null, enabled: true, updatedAt: null };
  }
  return {
    webhookUrl: cleanStr(raw.webhookUrl),
    chatId: cleanStr(raw.chatId),
    enabled: raw.enabled !== false,
    updatedAt: cleanStr(raw.updatedAt),
  };
}

export async function saveWorkspacePushSettings(
  db: DatabaseAdapter,
  workspaceId: string,
  input: { webhookUrl?: string | null; chatId?: string | null; enabled?: boolean },
): Promise<WorkspacePushSettings> {
  const patch = {
    ...(input.webhookUrl !== undefined && { webhookUrl: cleanStr(input.webhookUrl) }),
    ...(input.chatId !== undefined && { chatId: cleanStr(input.chatId) }),
    ...(input.enabled !== undefined && { enabled: input.enabled }),
    updatedAt: new Date().toISOString(),
  };
  const res = await db.query(
    `UPDATE workspaces
       SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{ceoDailyPush}',
             (CASE WHEN jsonb_typeof(settings->'ceoDailyPush') = 'object'
                   THEN settings->'ceoDailyPush' ELSE '{}'::jsonb END) || $2::jsonb, true),
           updated_at = NOW()
       WHERE id = $1::uuid RETURNING settings`,
    [workspaceId, JSON.stringify(patch)],
  );
  return directSettings(res.rows[0]?.settings?.ceoDailyPush);
}
