/**
 * pi CLI（pi -p）作为普通 LLM provider（staged 用，MN_STAGED_LLM=pi-cli）：
 * system + 共享前缀写进 --append-system-prompt 文件（可缓存），其余 user 走 stdin；
 * --mode json 事件流取最后一条 assistant message_end；网关 429/529 退避重试；
 * pi 失败 / 批次 latch 已切换 → 兜底 claude CLI（保留 Bella DeepSeek 政策）。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { takeBellaUsage, withRunArchive, clearArchiveLatch } from '../../../src/lib/archiveBatch.js';
import { PiCliLLMProvider, type PiCliExec } from '../../../src/providers/piCliLlm.js';
import { ClaudeCliLLMProvider, type ClaudeCliExec } from '../../../src/providers/claudeCliLlm.js';

/** pi --mode json 事件流的假输出（逐行 JSON） */
function piEvents(assistant: {
  text?: string; usage?: Record<string, number>; model?: string; aborted?: boolean;
} | null, extra: any[] = []): string {
  const lines: any[] = [
    { type: 'session_start' },
    { type: 'message_end', message: { role: 'system', content: [{ type: 'text', text: 'sys' }] } },
    { type: 'message_end', message: { role: 'user', content: [{ type: 'text', text: 'u' }] } },
    ...extra,
  ];
  if (assistant) {
    lines.push({
      type: 'message_end',
      message: {
        role: 'assistant',
        ...(assistant.model ? { model: assistant.model } : {}),
        content: [{ type: 'text', text: assistant.text ?? '' }],
        ...(assistant.usage ? { usage: assistant.usage } : {}),
      },
    });
    lines.push({ type: 'turn_end', toolResults: [] });
    lines.push({ type: 'agent_settled', aborted: assistant.aborted ?? false });
  }
  return lines.map((e) => JSON.stringify(e)).join('\n');
}
const OK = { text: '{"ok":true}', usage: { input: 5, output: 20, cacheRead: 9000, cacheWrite: 100, totalTokens: 9125 } };

function fakeExec(out: string, capture: any = {}): PiCliExec {
  return vi.fn(async (bin, args, stdin, env) => {
    const i = args.indexOf('--append-system-prompt');
    capture.system = i >= 0 ? readFileSync(args[i + 1], 'utf8') : null;
    Object.assign(capture, { bin, args, stdin, env });
    return { code: 0, stdout: out, stderr: '' };
  }) as any;
}
function fakeClaudeExec(out: any, capture: any = {}): ClaudeCliExec {
  return vi.fn(async (bin, args, stdin, env) => {
    capture.calls = (capture.calls ?? 0) + 1;
    Object.assign(capture, { bin, args, stdin, env });
    return { code: 0, stdout: JSON.stringify(out), stderr: '' };
  }) as any;
}
const CLAUDE_OK = { type: 'result', is_error: false, result: '{"ok":true}', usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 20 } };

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
/** pi 的网关 429：stderr 行首裸露状态码（pi 1.7.0 实测形态） */
const ERR429 = { code: 1, stdout: '', stderr: '429 {"error":{"code":"429","message":"rate limited"}}' };

/** 独立 latch 文件 + 批次 ID，避免读到本机真实 latch 或污染它 */
function isolateBatch(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'mn-pi-test-'));
  vi.stubEnv('MN_ARCHIVE_LATCH_FILE', join(dir, 'latch.json'));
  vi.stubEnv('MN_ARCHIVE_BATCH_ID', 'unit-batch');
  vi.stubEnv('MN_STAGED_PI_MODEL', 'glm-5.3-flash');
  vi.stubEnv('MN_CLI_429_BACKOFF_MS', '1');
  return () => {
    clearArchiveLatch();
    rmSync(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  };
}

describe('PiCliLLMProvider', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('cachePrefix 匹配：system+前缀进 system 文件，余下走 stdin；隔离旗标齐全；usage 归一', async () => {
    const cap: any = {};
    const p = new PiCliLLMProvider({ exec: fakeExec(piEvents(OK), cap) });
    const r = await p.generate('PREFIX\n## 本路任务：people', { systemPrompt: 'SYS', cachePrefix: 'PREFIX', model: 'glm-5.3-flash' });
    expect(cap.system).toBe('SYS\n\nPREFIX');
    expect(cap.stdin).toBe('\n## 本路任务：people');
    expect(cap.bin).toBe(process.env.PI_CLI_BIN?.trim() || 'pi');
    expect(cap.args).toEqual(expect.arrayContaining([
      '-p', '--mode', 'json', '--no-session', '--no-tools', '--no-mcp', '--no-skills',
      '--no-extensions', '--no-prompt-templates', '--no-context-files', '--no-themes',
      '--no-approve', '--provider', 'bella', '--model', 'glm-5.3-flash',
    ]));
    expect(cap.args.indexOf('--thinking')).toBe(-1); // 默认不传（glm-5.3-flash 关思考返回空正文）
    expect(r.content).toBe('{"ok":true}');
    expect(r.usage).toMatchObject({ inputTokens: 9105, outputTokens: 20, cacheReadTokens: 9000, cacheWriteTokens: 100 });
  });

  it('无 cachePrefix：system 文件只有 system，prompt 全走 stdin', async () => {
    const cap: any = {};
    const p = new PiCliLLMProvider({ exec: fakeExec(piEvents(OK), cap) });
    await p.generate('hello', { systemPrompt: 'SYS' });
    expect(cap.system).toBe('SYS');
    expect(cap.stdin).toBe('hello');
  });

  it('模型：params.model 非 glm 系（如 sonnet）时用 MN_STAGED_PI_MODEL', async () => {
    vi.stubEnv('MN_STAGED_PI_MODEL', 'glm-5.3-flash');
    const cap: any = {};
    const p = new PiCliLLMProvider({ exec: fakeExec(piEvents(OK), cap) });
    await p.generate('x', { model: 'sonnet' });
    expect(cap.args[cap.args.indexOf('--model') + 1]).toBe('glm-5.3-flash');
  });

  it('取事件流最后一条 assistant message_end 的正文', async () => {
    const out = piEvents({ text: 'final' }, [
      { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'earlier' }] } },
    ]);
    const p = new PiCliLLMProvider({ exec: fakeExec(out) });
    expect((await p.generate('x')).content).toBe('final');
  });

  it('无 assistant 正文 / 空正文 / aborted → 抛错', async () => {
    vi.stubEnv("MN_CLI_429_BACKOFF_MS", "1");
    const none = new PiCliLLMProvider({ exec: fakeExec(piEvents(null)) });
    await expect(none.generate('x')).rejects.toThrow('缺少 assistant 正文');
    const empty = new PiCliLLMProvider({ exec: fakeExec(piEvents({ text: ' ' })) });
    await expect(empty.generate('x')).rejects.toThrow('正文为空');
    const aborted = new PiCliLLMProvider({ exec: fakeExec(piEvents({ ...OK, aborted: true })) });
    await expect(aborted.generate('x')).rejects.toThrow('aborted');
  });

  it('非零退出带 stderr 摘要', async () => {
    const p = new PiCliLLMProvider({ exec: fakeExec('', {}) });
    (p as any).exec = vi.fn(async () => ({ code: 1, stdout: '', stderr: 'ECONNREFUSED boom' }));
    await expect(p.generate('x')).rejects.toThrow(/exit 1.*ECONNREFUSED boom/s);
  });

  it('子进程 env 保留（pi 用自己的 auth.json，不剥网关变量）', async () => {
    const cap: any = {};
    process.env.ANTHROPIC_BASE_URL = 'https://gw';
    try {
      await new PiCliLLMProvider({ exec: fakeExec(piEvents(OK), cap) }).generate('x', {});
    } finally { delete process.env.ANTHROPIC_BASE_URL; }
    expect(cap.env.ANTHROPIC_BASE_URL).toBe('https://gw');
  });

  it('执行模型随事件上报时记入 Bella 回执；未上报不记', async () => {
    vi.stubEnv('MN_ARCHIVE_BATCH_ID', 'unit-batch');
    const withModel = new PiCliLLMProvider({ exec: fakeExec(piEvents({ ...OK, model: 'GLM-5.3-Flash' })) });
    await withRunArchive({ runId: 'pi-model-known', archiveBatchId: 'unit-batch' },
      () => withModel.generate('x', { model: 'glm-5.3-flash' }));
    expect(takeBellaUsage('pi-model-known')?.models).toMatchObject({ 'GLM-5.3-Flash': 1 });

    const noModel = new PiCliLLMProvider({ exec: fakeExec(piEvents(OK)) });
    await withRunArchive({ runId: 'pi-model-unknown', archiveBatchId: 'unit-batch' },
      () => noModel.generate('x', { model: 'glm-5.3-flash' }));
    expect(takeBellaUsage('pi-model-unknown')).toBeNull();
  });

  describe('网关 429/529 退避 + claude CLI 兜底', () => {
    it('主模型 429（行首裸状态码）→ 指数退避后同模型重试成功', async () => {
      const done = isolateBatch();
      try {
        const cap: { calls?: number } = {};
        const p = new PiCliLLMProvider({ exec: seqExec([ERR429, ERR429, { stdout: piEvents(OK) }], cap) });
        const r = await withRunArchive({ runId: 'pi-backoff', archiveBatchId: 'unit-batch' },
          () => p.generate('x', { model: 'glm-5.3-flash' }));
        expect(r.content).toBe('{"ok":true}');
        expect(cap.calls).toBe(3);
      } finally { done(); }
    });

    it('pi 退避耗尽 → 批次 latch 切换 + 兜底 claude（直连 fallback 模型）；后续调用跳过 pi', async () => {
      const done = isolateBatch();
      try {
        const piCap: { calls?: number } = {};
        const clCap: { calls?: number } = {};
        const p = new PiCliLLMProvider({
          exec: seqExec([ERR429, ERR429, ERR429], piCap),
          fallback: new ClaudeCliLLMProvider({ exec: fakeClaudeExec(CLAUDE_OK, clCap) }),
        });
        const r = await withRunArchive({ runId: 'pi-fallback', archiveBatchId: 'unit-batch' },
          () => p.generate('x', { model: 'glm-5.3-flash' }));
        expect(r.content).toBe('{"ok":true}');
        expect(piCap.calls).toBe(3);          // 主模型 1+2 次（默认重试 2 次）
        expect(clCap.calls).toBe(1);          // 兜底 1 次（latch 已切 → DeepSeek 直连）
        expect(takeBellaUsage('pi-fallback')?.fallback429).toBe(1);
        // latch 已切换：下一次同批次调用不再撞 pi
        const piCap2: { calls?: number } = {};
        const p2 = new PiCliLLMProvider({
          exec: seqExec([{ stdout: piEvents(OK) }], piCap2),
          fallback: new ClaudeCliLLMProvider({ exec: fakeClaudeExec(CLAUDE_OK, {}) }),
        });
        await withRunArchive({ runId: 'pi-fallback-2', archiveBatchId: 'unit-batch' },
          () => p2.generate('x', { model: 'glm-5.3-flash' }));
        expect(piCap2.calls ?? 0).toBe(0);
      } finally { done(); }
    });

    it('非网关错误（无 429/529 特征）不重试、不切 latch，直接兜底', async () => {
      const done = isolateBatch();
      try {
        const piCap: { calls?: number } = {};
        const clCap: { calls?: number } = {};
        const p = new PiCliLLMProvider({
          exec: seqExec([{ code: 1, stdout: '', stderr: 'boom' }], piCap),
          fallback: new ClaudeCliLLMProvider({ exec: fakeClaudeExec(CLAUDE_OK, clCap) }),
        });
        const r = await withRunArchive({ runId: 'pi-nogw', archiveBatchId: 'unit-batch' },
          () => p.generate('x', { model: 'glm-5.3-flash' }));
        expect(r.content).toBe('{"ok":true}');
        expect(piCap.calls).toBe(1);
        expect(clCap.calls).toBe(1);
        expect(takeBellaUsage('pi-nogw')?.fallback429 ?? 0).toBe(0);
      } finally { done(); }
    });

    it('无 fallback 注入时错误照常传播', async () => {
      const p = new PiCliLLMProvider({ exec: seqExec([{ code: 1, stdout: '', stderr: 'boom' }]) });
      await expect(p.generate('x', {})).rejects.toThrow(/boom/);
    });
  });

  it('embed 不支持 / checkHealth 恒真', async () => {
    const p = new PiCliLLMProvider({ exec: fakeExec(piEvents(OK)) });
    await expect(p.embed('x')).rejects.toThrow(/不支持/);
    expect(await p.checkHealth()).toBe(true);
    expect(p.getAvailableModels().length).toBeGreaterThan(0);
  });
});

describe('pi 通道保护', () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each([{code:1}, {stdout:piEvents({text:''})}, {stdout:JSON.stringify({type:'message_end',message:{role:'assistant',stopReason:'error',errorMessage:'HTTP 429',content:'partial'}})}])('静默失败或结构化网关错误先重试',async first=>{
    vi.stubEnv('MN_CLI_429_BACKOFF_MS','1');
    const exec=seqExec([first,{stdout:piEvents(OK)}]);
    expect((await new PiCliLLMProvider({exec}).generate('x')).content).toBe(OK.text);
    expect(exec).toHaveBeenCalledTimes(2);
  });
  it('多个实例共享并发上限',async()=>{
    vi.stubEnv('MN_STAGED_PI_CONCURRENCY','2');
    let peak=0,active=0;
    const exec=async()=>{peak=Math.max(peak,++active);await Promise.resolve();active--;return piEvents(OK)};
    await Promise.all(Array.from({length:6},()=>new PiCliLLMProvider({exec}).generate('x')));
    expect(peak).toBe(2);
  });
});

it('静默退出时事件流中的用户内容不计入网关状态，仅重试一次',async()=>{
  const done=isolateBatch();
  try {
    const exec=seqExec([{code:1,stdout:JSON.stringify({type:'message_end',message:{role:'user',content:'HTTP 429'}})}]);
    const p=new PiCliLLMProvider({exec});
    await expect(withRunArchive({runId:'silent',archiveBatchId:'unit-batch'},()=>p.generate('x'))).rejects.toThrow('exit 1');
    expect(exec).toHaveBeenCalledTimes(2);
    expect(takeBellaUsage('silent')?.fallback429??0).toBe(0);
  } finally { done(); }
});

it('账户错误 1302 只退避一次，不作为 HTTP 429 切换依据', async () => {
  const done = isolateBatch();
  try {
    const exec = seqExec([{ code: 1, stderr: '{"error":{"code":"1302"}}' }]);
    const p = new PiCliLLMProvider({ exec });
    await expect(withRunArchive({ runId: 'quota', archiveBatchId: 'unit-batch' }, () => p.generate('x'))).rejects.toThrow();
    expect(exec).toHaveBeenCalledTimes(2);
    expect(takeBellaUsage('quota')?.fallback429 ?? 0).toBe(0);
  } finally { done(); }
});
