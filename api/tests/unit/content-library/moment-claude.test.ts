import { existsSync, readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMomentWriter } from '../../../src/modules/content-library/moments/claude.js';

const exec = vi.hoisted(() => vi.fn());
const settings = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ execFile: exec }));
vi.mock('../../../src/modules/content-library/infographics/renderer.js', () => ({
  DEFAULT_BELLA_GATEWAY: 'https://bella-openapi.ke.com', readClaudeSettingsBella: settings,
}));

const model = 'glm-5.3-flash';
const baseUrl = 'https://bella-openapi.ke.com';
const result = { type: 'result', subtype: 'success', result: '一封短信', modelUsage: { 'GLM-5.3-Flash': {} } };
const env = { BELLA_API_KEY: 'test-token', MOMENTS_CLAUDE_BIN: '/usr/local/bin/claude' };
const instructions = '只写一段温柔的短信';
const excerpt = '这是允许用于测试的虚构片段';

function respond(output: string, err?: Error) {
  const capture = { system: '', prompt: '' };
  exec.mockImplementationOnce((_bin, args, _opts, done) => {
    capture.system = readFileSync(args[args.indexOf('--system-prompt-file') + 1], 'utf8');
    const stdin = new PassThrough();
    stdin.on('data', data => { capture.prompt += data; });
    stdin.on('end', () => done(err, output, 'private stderr'));
    return { stdin };
  });
  return capture;
}

describe('小笺的 Claude CLI 只请求 Bella GLM', () => {
  beforeEach(() => { exec.mockReset(); settings.mockReset().mockReturnValue(null); });

  it('不使用 OAuth、其他供应商的共享密钥或禁用的本机配置', () => {
    expect(createMomentWriter({ ANTHROPIC_AUTH_TOKEN: 'other', ANTHROPIC_BASE_URL: 'https://other.example' })).toBeNull();
    settings.mockReturnValue({ baseUrl, apiKey: 'local' });
    expect(createMomentWriter({ BELLA_DISABLE_CLAUDE_SETTINGS: 'true' })).toBeNull();
    expect(exec).not.toHaveBeenCalled();
  });

  it.each(['http://bella-openapi.ke.com', baseUrl + '.invalid', baseUrl + ':9999',
    'https://user@bella-openapi.ke.com', baseUrl + '/other', baseUrl + '?q=1'])('拒绝目标 %s', base => {
    settings.mockReturnValue({ baseUrl: base, apiKey: 'test-token' });
    expect(createMomentWriter({})).toBeNull();
  });

  it('读取已核验的本机网关前缀，兼容事件数组，实际模型的大小写不限', async () => {
    settings.mockReturnValue({ baseUrl: baseUrl + '/api/anthropic/', apiKey: 'local' });
    const writer = createMomentWriter({})!;
    expect(writer.destination).toBe(baseUrl + '/api/anthropic/v1/messages');
    respond(JSON.stringify([{type:'init'}, result]));
    await expect(writer.write(instructions, excerpt)).resolves.toBe(result.result);
    expect(exec.mock.calls[0][2].env.ANTHROPIC_AUTH_TOKEN).toBe('local');
  });

  it('单次、限时、无工具、无项目上下文，模型和网关不能被环境改写，输入不出现在 argv', async () => {
    const writer = createMomentWriter({
      ...env, ANTHROPIC_MODEL: 'sonnet', ANTHROPIC_BASE_URL: 'https://other.example',
      GEMINI_API_KEY: 'private', DATABASE_URL: 'private', CLAUDE_CODE_EXTRA_BODY: 'private',
    })!;
    expect(writer).toMatchObject({ destination: baseUrl + '/v1/messages', model });
    const capture = respond(JSON.stringify(result));
    await expect(writer.write(instructions, excerpt)).resolves.toBe(result.result);
    expect(capture).toEqual({ system: instructions, prompt: excerpt });
    const [bin, args, opts] = exec.mock.calls[0];
    expect(bin).toBe(env.MOMENTS_CLAUDE_BIN);
    expect(opts).toMatchObject({ timeout: 90_000, killSignal: 'SIGKILL' });
    expect(opts.env).toMatchObject({
      ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_AUTH_TOKEN: 'test-token',
      ANTHROPIC_MODEL: model, ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
      ANTHROPIC_DEFAULT_SONNET_MODEL: model, ANTHROPIC_DEFAULT_OPUS_MODEL: model,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', HOME: opts.cwd,
    });
    expect(JSON.stringify(opts.env)).not.toContain('private');
    expect(args).toEqual(expect.arrayContaining(['--strict-mcp-config','--disable-slash-commands','--no-session-persistence']));
    for (const [flag, value] of [['--max-turns','1'],['--tools',''],['--model',model],['--setting-sources','project']]) {
      expect(args[args.indexOf(flag)+1]).toBe(value);
    }
    for (const privateInput of [instructions, excerpt, 'test-token']) expect(args.join(' ')).not.toContain(privateInput);
    expect(existsSync(opts.cwd)).toBe(false);
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it.each([
    { is_error:true }, { subtype:'error_max_turns' }, { modelUsage:{} }, { modelUsage:{sonnet:{}} },
    { modelUsage:{[model]:{},haiku:{}} }, { result:'   ' },
  ])('模型缺失、混用或错误时不接受输出，也不回退 %j', async changes => {
    respond(JSON.stringify({...result, ...changes}));
    await expect(createMomentWriter(env)!.write(instructions, excerpt)).rejects.toThrow();
    expect(exec).toHaveBeenCalledTimes(1);
    expect(existsSync(exec.mock.calls[0][2].cwd)).toBe(false);
  });

  it.each([undefined, new Error('test-token ' + excerpt)])('失败时不暴露错误流和原文', async error => {
    respond(excerpt, error);
    const failure = await createMomentWriter(env)!.write(instructions, excerpt).catch(e => e);
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).not.toMatch(/private stderr|test-token|虚构片段/);
    expect(exec).toHaveBeenCalledTimes(1);
  });
});
