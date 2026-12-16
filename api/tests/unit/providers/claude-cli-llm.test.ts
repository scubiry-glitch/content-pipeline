/**
 * claude CLI 作为普通 LLM provider（staged 用）：system + 共享前缀写进 --system-prompt-file（可缓存），
 * 其余 user 走 stdin；OAuth（剥掉 ANTHROPIC_* 网关 env）；usage 含缓存读写
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { takeBellaUsage, withRunArchive, clearArchiveLatch } from '../../../src/lib/archiveBatch.js';
import { ClaudeCliLLMProvider, stderrTail, type ClaudeCliExec } from '../../../src/providers/claudeCliLlm.js';

function fakeExec(out: any, capture: any = {}): ClaudeCliExec {
  return vi.fn(async (bin, args, stdin, env) => {
    const i = args.indexOf('--system-prompt-file');
    capture.system = i >= 0 ? readFileSync(args[i + 1], 'utf8') : null;
    Object.assign(capture, { bin, args, stdin, env });
    return { code: 0, stdout: JSON.stringify(out), stderr: '' };
  }) as any;
}
const OK = { type: 'result', is_error: false, result: '{"ok":true}', usage: { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 9000, output_tokens: 20 } };

/** 每次调用返回不同结果的 exec：seq[i] 全部消费完后重复最后一个 */
function seqExec(seq: Array<{ code?: number; stdout?: string; stderr?: string }>, capture: { calls?: number } = {}): any {
  let i = 0;
  return vi.fn(async () => {
    capture.calls = (capture.calls ?? 0) + 1;
    const s = seq[Math.min(i, seq.length - 1)];
    i++;
    return { code: s.code ?? 0, stdout: s.stdout ?? '', stderr: s.stderr ?? '' };
  });
}
const ERR429 = { code: 1, stderr: 'API Error: 429 {"type":"error","error":{"type":"rate_limit_error"}}' };
const ERR529 = { code: 1, stderr: 'API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}' };

/** 独立 latch 文件 + 批次 ID，避免读到本机真实 latch 或污染它 */
function isolateBatch(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'mn-cli-test-'));
  vi.stubEnv('MN_ARCHIVE_LATCH_FILE', join(dir, 'latch.json'));
  vi.stubEnv('MN_ARCHIVE_BATCH_ID', 'unit-batch');
  vi.stubEnv('MN_STAGED_CLAUDE_MODEL', 'glm-5.3-flash');
  vi.stubEnv('MN_CLI_429_BACKOFF_MS', '1');
  return () => {
    clearArchiveLatch();
    rmSync(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  };
}

describe('ClaudeCliLLMProvider', () => {
  it('cachePrefix 匹配：system+前缀进 system 文件，余下走 stdin；usage 归一', async () => {
    const cap: any = {};
    const p = new ClaudeCliLLMProvider({ exec: fakeExec(OK, cap) });
    const r = await p.generate('PREFIX\n## 本路任务：people', { systemPrompt: 'SYS', cachePrefix: 'PREFIX', model: 'sonnet' });
    expect(cap.system).toBe('SYS\n\nPREFIX');
    expect(cap.stdin).toBe('\n## 本路任务：people');
    expect(cap.args).toEqual(expect.arrayContaining(['-p', '--output-format', 'json', '--max-turns', '1', '--model', 'sonnet', '--strict-mcp-config', '--disable-slash-commands']));
    expect(cap.args[cap.args.indexOf('--tools') + 1]).toBe('');
    expect(r.content).toBe('{"ok":true}');
    expect(r.usage).toMatchObject({ inputTokens: 9105, outputTokens: 20, cacheReadTokens: 9000, cacheWriteTokens: 100 });
  });

  it('无 cachePrefix：system 文件只有 system，prompt 全走 stdin', async () => {
    const cap: any = {};
    const p = new ClaudeCliLLMProvider({ exec: fakeExec(OK, cap) });
    await p.generate('hello', { systemPrompt: 'SYS' });
    expect(cap.system).toBe('SYS');
    expect(cap.stdin).toBe('hello');
  });

  it('子进程 env 剥掉 ANTHROPIC_* 网关变量（走 OAuth）', async () => {
    const cap: any = {};
    process.env.ANTHROPIC_BASE_URL = 'https://gw';
    try {
      await new ClaudeCliLLMProvider({ exec: fakeExec(OK, cap) }).generate('x', {});
    } finally { delete process.env.ANTHROPIC_BASE_URL; }
    expect(cap.env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(cap.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });

  it('模型：params.model 非 claude 系（如 glm / deepseek）时用 MN_STAGED_CLAUDE_MODEL，默认 sonnet', async () => {
    const cap: any = {};
    await new ClaudeCliLLMProvider({ exec: fakeExec(OK, cap) }).generate('x', { model: 'glm-5.3-flash' });
    expect(cap.args[cap.args.indexOf('--model') + 1]).toBe('sonnet');
  });

  it('is_error → 抛错', async () => {
    const p = new ClaudeCliLLMProvider({ exec: fakeExec({ is_error: true, result: 'rate limited' }) });
    await expect(p.generate('x', {})).rejects.toThrow(/rate limited/);
  });

  it('接受只返回 stdout 的旧版 CLI 执行器', async () => {
    const provider = new ClaudeCliLLMProvider({ exec: async () => JSON.stringify(OK) });
    expect((await provider.generate('x')).content).toBe(OK.result);
  });

  it('未回传实际模型时不把请求模型记入 Bella 回执', async () => {
    vi.stubEnv('MN_ARCHIVE_BATCH_ID', 'unit-batch');
    try {
      const provider = new ClaudeCliLLMProvider({ exec: fakeExec(OK) });
      await withRunArchive({ runId: 'no-model-receipt', archiveBatchId: 'unit-batch' },
        () => provider.generate('x', { model: 'sonnet' }));
      expect(takeBellaUsage('no-model-receipt')).toBeNull();
    } finally { vi.unstubAllEnvs(); }
  });

  it('识别结构化错误并避免把响应正文拼入错误消息', async () => {
    const provider = new ClaudeCliLLMProvider({ exec: fakeExec({
      type: 'result', subtype: 'error_during_execution', result: 'private fixture text',
    }) });
    await expect(provider.generate('x')).rejects.toThrow(/^claude CLI 返回错误$/);
  });

  it('从事件数组读取最后一条 result 的正文和用量', async () => {
    const p = new ClaudeCliLLMProvider({ exec: fakeExec([
      { type: 'result', result: 'earlier' }, { type: 'assistant' }, OK, { type: 'system' },
    ]) });
    const r = await p.generate('x');
    expect(r.content).toBe(OK.result);
    expect(r.usage?.outputTokens).toBe(20);
  });

  it('拒绝缺少 result 的事件列表和空正文', async () => {
    const events = new ClaudeCliLLMProvider({ exec: fakeExec([{ type: 'assistant' }]) });
    await expect(events.generate('x')).rejects.toThrow('缺少结果对象');
    const empty = new ClaudeCliLLMProvider({ exec: fakeExec({ type: 'result', result: ' ' }) });
    await expect(empty.generate('x')).rejects.toThrow('结果正文为空');
  });

  describe('网关 429/529 指数退避重试（P3）', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('主模型 429/529 → 指数退避后同模型重试成功', async () => {
      const done = isolateBatch();
      try {
        const cap: { calls?: number } = {};
        const p = new ClaudeCliLLMProvider({ exec: seqExec([ERR429, ERR529, { stdout: JSON.stringify(OK) }], cap) });
        const r = await withRunArchive({ runId: 'p3-backoff', archiveBatchId: 'unit-batch' },
          () => p.generate('x', { model: 'glm-5.3-flash' }));
        expect(r.content).toBe('{"ok":true}');
        expect(cap.calls).toBe(3);
      } finally { done(); }
    });

    it('主模型退避耗尽 → 切 fallback；fallback 也可退避重试后成功；后续调用经 latch 直连 fallback', async () => {
      const done = isolateBatch();
      try {
        const cap: { calls?: number } = {};
        const p = new ClaudeCliLLMProvider({ exec: seqExec(
          [ERR429, ERR429, ERR429, ERR429, { stdout: JSON.stringify(OK) }], cap) });
        const r = await withRunArchive({ runId: 'p3-fallback', archiveBatchId: 'unit-batch' },
          () => p.generate('x', { model: 'glm-5.3-flash' }));
        expect(r.content).toBe('{"ok":true}');
        // 主模型 1+2 次（默认重试 2 次）+ fallback 1+1 次 = 5
        expect(cap.calls).toBe(5);
        const usage = takeBellaUsage('p3-fallback');
        expect(usage?.fallback429).toBe(1);
        // latch 已切换：下一次同批次调用直接走 fallback，不再撞主模型
        const cap2: { calls?: number } = {};
        const p2 = new ClaudeCliLLMProvider({ exec: seqExec([{ stdout: JSON.stringify(OK) }], cap2) });
        await withRunArchive({ runId: 'p3-fallback-2', archiveBatchId: 'unit-batch' },
          () => p2.generate('x', { model: 'glm-5.3-flash' }));
        expect(cap2.calls).toBe(1);
      } finally { done(); }
    });

    it('非网关错误（无 429/529 特征）不重试，立即传播', async () => {
      const done = isolateBatch();
      try {
        const cap: { calls?: number } = {};
        const p = new ClaudeCliLLMProvider({ exec: seqExec([{ stdout: JSON.stringify({ is_error: true, result: 'boom' }) }], cap) });
        await expect(withRunArchive({ runId: 'p3-no-retry', archiveBatchId: 'unit-batch' },
          () => p.generate('x', { model: 'glm-5.3-flash' }))).rejects.toThrow('claude CLI 返回错误');
        expect(cap.calls).toBe(1);
      } finally { done(); }
    });

    it('主/备模型退避耗尽后抛错（MN_CLI_429_RETRIES=1：主2次+备2次=4）', async () => {
      const done = isolateBatch();
      try {
        vi.stubEnv('MN_CLI_429_RETRIES', '1');
        const cap: { calls?: number } = {};
        const p = new ClaudeCliLLMProvider({ exec: seqExec([ERR429], cap) });
        await expect(withRunArchive({ runId: 'p3-exhaust', archiveBatchId: 'unit-batch' },
          () => p.generate('x', { model: 'glm-5.3-flash' }))).rejects.toThrow();
        expect(cap.calls).toBe(4);
      } finally { done(); }
    });
  });
});

describe('stderrTail · 非零退出附错误摘要', () => {
  it('保留真实错误、剔除网关模型名提示、压成单行并截断', () => {
    const err = 'Claude Code doesn\'t recognize the model "glm-5.3-flash", so ...\n[claude-code:unrecognized_model] {}\ndeploy/claude-cli-wrapper.sh: line 13: HOME: unbound variable\n';
    expect(stderrTail(err)).toBe(': deploy/claude-cli-wrapper.sh: line 13: HOME: unbound variable');
    expect(stderrTail('')).toBe('');
    expect(stderrTail('x'.repeat(500)).length).toBe(302);
  });
});

