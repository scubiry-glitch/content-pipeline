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
