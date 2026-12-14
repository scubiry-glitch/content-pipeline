export interface MomentDailyPushConfig {
  timeZone: string;
  autoEnabled: boolean;
  appId: string;
  appSecret: string;
  larkCliBin: string;
  appBaseUrl: string | null;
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
