import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { piCliChildEnv } from '../config/piCli.js';

/** 仅用于单次调用。调用方负责创建私有临时目录，并在子进程退出后清理。 */
export function piBellaEnv(dir: string, model: string, token: string, baseUrl: string): NodeJS.ProcessEnv {
  if (!/^GLM-5\.3-Flash$/i.test(model)) throw new Error('pi Bella 仅支持 GLM-5.3-Flash');
  if (!token?.trim() || /[\r\n\0]/.test(token)) throw new Error('pi Bella token 无效');
  const url = baseUrl.replace(/\/$/, '');
  if (url !== 'http://127.0.0.1:18900') {
    throw new Error('pi Bella baseUrl 未获授权');
  }

  const bella = {
    baseUrl: url,
    api: 'anthropic-messages',
    authHeader: true,
    apiKey: '$MN_PI_BELLA_TOKEN',
    models: [{ id: model, name: model, reasoning: true, input: ['text'] }],
  };
  writeFileSync(join(dir, 'models.json'), JSON.stringify({ providers: { bella } }), {
    flag: 'wx', mode: 0o600,
  });
  // Let the worker release the slot and retry on another account after a rate limit.
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ retry: { enabled: false } }), {
    flag: 'wx', mode: 0o600,
  });

  // 避免用户 auth.json 覆盖本次凭据，同时禁止 Pi 启动时联网刷新模型目录。
  const env: NodeJS.ProcessEnv = {
    HOME: dir, PI_CODING_AGENT_DIR: dir, PI_OFFLINE: '1', MN_PI_BELLA_TOKEN: token,
  };
  const parent = piCliChildEnv();
  for (const key of ['PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'SystemRoot']) {
    if (parent[key] !== undefined) env[key] = parent[key];
  }
  return env;
}
