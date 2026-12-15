// api/src/config/personLlmFallbacks.ts
// 人物画像 LLM 主通道（智谱）429/529/5xx 时的独立备用通道配置。

export interface PersonLlmFallbackChannel {
  id: string;
  label: string;
  url: string;
  apiKey: string;
  model: string;
  disableThinking: boolean;
}

function normalizeBase(url: string): string {
  return url.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
}

export function readPersonLlmFallbackChannels(
  env: Record<string, string | undefined> = process.env,
): PersonLlmFallbackChannel[] {
  const channels: PersonLlmFallbackChannel[] = [];

  const bellaBase = env.BELLA_API_BASE?.trim();
  const bellaKey = env.BELLA_API_KEY?.trim();
  if (bellaBase && bellaKey) {
    channels.push({
      id: 'bella',
      label: 'Bella 网关',
      url: `${normalizeBase(bellaBase)}/v1/chat/completions`,
      apiKey: bellaKey,
      model: env.ARCHIVE_FALLBACK_MODEL?.trim() || 'deepseek-v4.1-flash',
      disableThinking: true,
    });
  }

  const deepseekKey = env.DEEPSEEK_API_KEY?.trim();
  if (deepseekKey) {
    channels.push({
      id: 'deepseek',
      label: 'DeepSeek 官方',
      url: 'https://api.deepseek.com/v1/chat/completions',
      apiKey: deepseekKey,
      model: 'deepseek-chat',
      disableThinking: false,
    });
  }

  return channels;
}
