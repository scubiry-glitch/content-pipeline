import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DEFAULT_BELLA_GATEWAY, readClaudeSettingsBella } from '../infographics/renderer.js';

export type MomentWriter = {
  destination: string;
  model: string;
  write: (instructions: string, prompt: string) => Promise<string>;
};

const model = 'glm-5.3-flash';

function bellaBase(value?: string) {
  const base = value?.trim().replace(/\/+$/, '').replace(/^https:\/\/bella-openapi\.ke\.com:443(?=\/|$)/i, DEFAULT_BELLA_GATEWAY);
  return base === DEFAULT_BELLA_GATEWAY || base === DEFAULT_BELLA_GATEWAY + '/api/anthropic' ? base : null;
}

function credentials(env: NodeJS.ProcessEnv) {
  const key = env.BELLA_API_KEY?.trim() || env.BELLA_AUTH_TOKEN?.trim();
  const base = bellaBase(env.ANTHROPIC_BASE_URL);
  if (key) return { base: base ?? DEFAULT_BELLA_GATEWAY, key };
  if (base && env.ANTHROPIC_AUTH_TOKEN?.trim()) return { base, key: env.ANTHROPIC_AUTH_TOKEN.trim() };
  if (env.BELLA_DISABLE_CLAUDE_SETTINGS === 'true') return null;
  const settings = readClaudeSettingsBella(env.HOME ? join(env.HOME, '.claude', 'settings.json') : undefined);
  const configured = bellaBase(settings?.baseUrl);
  return configured && settings ? { base: configured, key: settings.apiKey } : null;
}

function readResult(stdout: string): string {
  let parsed;
  try { parsed = JSON.parse(stdout); } catch { throw Error('Claude CLI 输出格式异常'); }
  const result = Array.isArray(parsed) ? parsed.reverse().find(event => event?.type === 'result') : parsed;
  if (result?.type !== 'result' || result.is_error || result.subtype !== 'success'
    || typeof result.result !== 'string' || !result.result.trim()) throw Error('Claude CLI 未返回有效正文');
  const models = Object.keys(result.modelUsage ?? {});
  if (models.length !== 1 || models[0].toLowerCase() !== model) throw Error('Claude CLI 未能核实指定的 GLM 模型');
  return result.result.trim();
}

// The caller audits the approved input and commits the egress decision before write().
// Run the real CLI directly. The meeting wrapper can change gateway settings and archive model.
export function createMomentWriter(env: NodeJS.ProcessEnv): MomentWriter | null {
  const auth = credentials(env);
  if (!auth) return null;
  const bin = env.MOMENTS_CLAUDE_BIN?.trim() || env.CLAUDE_CLI_REAL_BIN?.trim() || 'claude';
  const path = env.PATH;
  return {
    destination: auth.base + '/v1/messages',
    model,
    async write(instructions, prompt) {
      const dir = await mkdtemp(join(tmpdir(), 'moment-claude-'));
      try {
        const file = join(dir, 'system.txt');
        await writeFile(file, instructions, { mode: 0o600 });
        const args = [
          '-p', '--output-format', 'json', '--max-turns', '1', '--model', model,
          '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
          '--setting-sources', 'project', '--system-prompt-file', file,
        ];
        const stdout = await new Promise<string>((resolve, reject) => {
          const fail = () => reject(Error('Claude CLI 调用失败或超时'));
          const proc = execFile(bin, args, {
            cwd: dir, timeout: 90_000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024, encoding: 'utf8',
            env: {
              PATH: path, HOME: dir, CLAUDE_CONFIG_DIR: join(dir, '.claude'), TMPDIR: dir,
              CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', MAX_THINKING_TOKENS: '1024',
              ANTHROPIC_BASE_URL: auth.base, ANTHROPIC_AUTH_TOKEN: auth.key,
              ANTHROPIC_MODEL: model, ANTHROPIC_SMALL_FAST_MODEL: model,
              ANTHROPIC_DEFAULT_HAIKU_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model,
              ANTHROPIC_DEFAULT_OPUS_MODEL: model,
            },
          }, (error, out) => error ? fail() : resolve(out));
          proc.stdin?.on('error', fail).end(prompt);
        });
        return readResult(stdout);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
