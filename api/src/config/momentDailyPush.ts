export interface MomentDailyPushConfig {
  timeZone: string;
  autoEnabled: boolean;
  appId: string;
  appSecret: string;
  larkCliBin: string;
  appBaseUrl: string | null;
}

export interface BellaCardArtCredentials {
  apiKey: string;
  baseUrl: string;
  model: string;
  cardArtEnabled: boolean;
}

export function readMomentDailyPushConfig(env: NodeJS.ProcessEnv = process.env): MomentDailyPushConfig {
  const flag = env.MOMENT_DAILY_PUSH_AUTO;
  const autoEnabled = flag === '1' || (flag !== '0' && env.CEO_DAILY_PUSH_AUTO === '1');
  return {
    timeZone: (env.MOMENT_DAILY_PUSH_TZ || 'Asia/Shanghai').trim(),
    autoEnabled,
    appId: (env.MOMENTS_FEISHU_APP_ID ?? env.FEISHU_APP_ID ?? env.LARK_APP_ID ?? '').trim(),
    appSecret: (env.MOMENTS_FEISHU_APP_SECRET ?? env.FEISHU_APP_SECRET ?? env.LARK_APP_SECRET ?? '').trim(),
    larkCliBin: (env.LARK_CLI_BIN || 'lark-cli').trim(),
    appBaseUrl: (env.APP_PUBLIC_BASE_URL ?? env.APP_BASE_URL ?? '').trim() || null,
  };
}

export function readBellaCardArtCredentials(env: NodeJS.ProcessEnv = process.env): BellaCardArtCredentials {
  const apiKey = (env.BELLA_API_KEY ?? env.BELLA_AUTH_TOKEN ?? '').trim();
  const baseUrl = (env.BELLA_BASE_URL ?? env.BELLA_API_BASE_URL ?? 'https://bella-openapi.ke.com').trim();
  const model = (env.MOMENTS_CARD_ART_MODEL || 'doubao-seedream-5.0-pro-gen').trim();
  const cardArtEnabled = env.MOMENTS_CARD_ART_ENABLED !== '0' && Boolean(apiKey);
  return { apiKey, baseUrl, model, cardArtEnabled };
}

/** 某工作区信笺日推改走自己的飞书应用和群（如公共事务线用爽爽机器人），不碰 CEO 日报绑定。 */
export interface MomentWorkspaceApp {
  chatId: string;
  appId: string;
  appSecret: string;
}

/**
 * MOMENTS_DAILY_PUSH_WORKSPACE_APPS = {"<workspaceId>": {"chatId":"oc_…","appIdEnv":"…","appSecretEnv":"…"}}
 * 只存环境变量名，密钥本身另放一个变量；配置不完整的工作区直接忽略（回落到默认绑定）。
 */
export function readMomentWorkspaceApps(env: NodeJS.ProcessEnv = process.env): Map<string, MomentWorkspaceApp> {
  const out = new Map<string, MomentWorkspaceApp>();
  const raw = env.MOMENTS_DAILY_PUSH_WORKSPACE_APPS?.trim();
  if (!raw) return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!parsed || typeof parsed !== 'object') return out;
  for (const [ws, v] of Object.entries(parsed as Record<string, unknown>)) {
    const o = (v ?? {}) as Record<string, unknown>;
    const chatId = typeof o.chatId === 'string' ? o.chatId.trim() : '';
    const appId = typeof o.appIdEnv === 'string' ? (env[o.appIdEnv] ?? '').trim() : '';
    const appSecret = typeof o.appSecretEnv === 'string' ? (env[o.appSecretEnv] ?? '').trim() : '';
    if (/^oc_[A-Za-z0-9]+$/.test(chatId) && appId && appSecret) out.set(ws, { chatId, appId, appSecret });
  }
  return out;
}
