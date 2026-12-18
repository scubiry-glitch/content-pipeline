import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { piBellaEnv } from '../../../src/providers/piBellaEnv.js';

vi.mock('../../../src/config/piCli.js', () => ({
  piCliChildEnv: () => ({
    PATH: '/bin', LANG: 'zh_CN.UTF-8', HOME: '/old-home',
    PI_CODING_AGENT_DIR: '/old-agent', MN_PI_BELLA_TOKEN: 'stale-token',
    ANTHROPIC_AUTH_TOKEN: 'other-token', OPENAI_API_KEY: 'other-key',
    HTTPS_PROXY: 'https://proxy.invalid', NODE_OPTIONS: '--require=untrusted',
    DATABASE_URL: 'unrelated', PRIVATE_SETTING: 'unrelated',
  }),
}));

const local = 'http://127.0.0.1:18900';
const remote = 'https://bella-openapi.ke.com';
const token = 'fake-account-token';
const model = 'GLM-5.3-Flash';

describe('piBellaEnv', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mn-pi-bella-test-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it.each([
    [local, model, local],
    [local + '/', 'glm-5.3-flash', local],
    [local, 'Glm-5.3-FLASH', local],
  ])('独立目录只写 Bella 配置，令牌只在子进程环境中传递（%s）', (url, id, baseUrl) => {
    const env = piBellaEnv(dir, id, token, url);
    expect(env).toStrictEqual({
      PATH: '/bin', LANG: 'zh_CN.UTF-8', HOME: dir, PI_CODING_AGENT_DIR: dir,
      PI_OFFLINE: '1', MN_PI_BELLA_TOKEN: token,
    });
    expect(readdirSync(dir).sort()).toEqual(['models.json', 'settings.json']);
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).retry.enabled).toBe(false);
    const path = join(dir, 'models.json');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const config = readFileSync(path, 'utf8');
    expect(config).not.toContain(token);
    expect(JSON.parse(config)).toEqual({
      providers: {
        bella: {
          baseUrl, api: 'anthropic-messages', authHeader: true, apiKey: '$MN_PI_BELLA_TOKEN',
          models: [{ id, name: id, reasoning: true, input: ['text'] }],
        },
      },
    });
  });

  it.each([
    '', remote, remote + '/', 'http://localhost:18900', 'http://127.0.0.1:18901', 'http://bella-openapi.ke.com',
    remote + '.invalid', remote + '@invalid', remote + '/v1', remote + '//', remote + '/..',
    remote + '?q=1', remote + '#fragment', local + '/%2e', local + '\n',
  ])('写入前拒绝未授权地址 %j', url => {
    expect(() => piBellaEnv(dir, model, token, url)).toThrow(/baseUrl/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it.each(['', 'GLM-5.3', 'glm-5.3-flash:low', 'glm-5x3-flash', 'other/model'])(
    '写入前拒绝不匹配的模型 %j', id => {
      expect(() => piBellaEnv(dir, id, token, local)).toThrow(/GLM-5\.3-Flash/);
      expect(readdirSync(dir)).toEqual([]);
    },
  );

  it.each(['', '  ', token + '\r\n', token + '\0'])('拒绝无效凭据且错误消息不回显凭据', invalid => {
    expect(() => piBellaEnv(dir, model, invalid, local)).toThrow(/^pi Bella token 无效$/);
    expect(readdirSync(dir)).toEqual([]);
  });
});
