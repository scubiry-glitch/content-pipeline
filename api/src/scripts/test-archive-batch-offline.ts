// scripts/test-archive-batch-offline.ts — 归档批次 429/529 降级 + bellaUsage 审计离线测试
//
// 用注入的 mock exec（不出网、不碰真实网关/凭证）+ 隔离临时 latch 文件，覆盖：
//   1. 网关真实 429（is_error 结构化）→ 切 DeepSeek 重试一次成功
//   2. latch 已切换 → 本批后续调用直接走 DeepSeek（pre-switch，不计切换次数）
//   3. 网关真实 529 → 同上
//   4. 其它错误（500）→ 照常传播，不切
//   5. 成功正文含 429/529 数字 → 绝不误切
//   6. DeepSeek 再限流 → 传播，不无限重试（latch 已记第一次切换）
//   7. 无批次上下文（合成探针）→ 政策失效，不切、不写 latch、不计数
//   8. archiveBatchId 不匹配 → 政策失效
//   9. 5 路并发 → latch 只切一次、per-run 统计互不串、每 run fallback 计数正确
//
// 运行：cd api && npx tsx src/scripts/test-archive-batch-offline.ts
// 不需要 DB / 网关 / 密钥。

import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClaudeCliLLMProvider, type ClaudeCliExec, type ClaudeCliExecResult } from '../providers/claudeCliLlm.js';
import {
  ARCHIVE_FALLBACK_MODEL,
  ARCHIVE_PRIMARY_MODEL,
  archiveLatchFile,
  clearArchiveLatch,
  latchMarkSwitched,
  takeBellaUsage,
  withRunArchive,
} from '../lib/archiveBatch.js';

let passed = 0;
let failed = 0;
function ok(cond: boolean, name: string, extra = '') {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name} ${extra}`); }
}

// ---------------------------------------------------------------------------
// mock 场景编排
// ---------------------------------------------------------------------------

type MockReply = (model: string, stdin?: string, callNo?: number) => ClaudeCliExecResult | Promise<ClaudeCliExecResult>;

interface MockState { script: MockReply; calls: Array<{ model: string; stdinLen: number; callNo: number }> }

function makeMock(): { provider: ClaudeCliLLMProvider; state: MockState } {
  const state: MockState = { script: () => ({ code: 1, stdout: '', stderr: 'mock not configured' }), calls: [] };
  const exec: ClaudeCliExec = async (_bin, args, stdin, _env, _timeoutMs) => {
    const i = args.indexOf('--model');
    const model = i >= 0 ? args[i + 1] : '(none)';
    const callNo = state.calls.length + 1;
    state.calls.push({ model, stdinLen: stdin.length, callNo });
    return state.script(model, stdin, callNo);
  };
  return { provider: new ClaudeCliLLMProvider({ exec }), state };
}

function resultObj(model: string, content: string, isError = false, subtype = 'success'): string {
  return JSON.stringify({
    type: 'result', subtype, is_error: isError,
    result: content,
    usage: { input_tokens: 10, output_tokens: 5 },
    modelUsage: { [model]: { inputTokens: 10, outputTokens: 5, costUSD: 0 } },
  });
}

function freshLatchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mn-archive-test-'));
  process.env.MN_ARCHIVE_LATCH_FILE = join(dir, 'latch.json');
  process.env.MN_ARCHIVE_BATCH_ID = 'test-batch';
  return dir;
}

function latchContent(): any | null {
  try { return JSON.parse(readFileSync(archiveLatchFile(), 'utf-8')); } catch { return null; }
}

const ORIGINAL = { latch: process.env.MN_ARCHIVE_LATCH_FILE, batch: process.env.MN_ARCHIVE_BATCH_ID, model: process.env.MN_STAGED_CLAUDE_MODEL };
function restore(dir: string) {
  process.env.MN_ARCHIVE_LATCH_FILE = ORIGINAL.latch;
  process.env.MN_ARCHIVE_BATCH_ID = ORIGINAL.batch;
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* noop */ }
}

async function main() {
  process.env.MN_STAGED_CLAUDE_MODEL = 'glm-5.3-flash';
  console.log('== 离线测试：归档批次 429/529 降级 + bellaUsage 审计 ==\n');

  // ---- 场景 1：网关真实 429 → 切 DeepSeek 重试成功 ----
  {
    const dir = freshLatchDir();
    const { provider, state } = makeMock();
    state.script = (model) => {
      if (model === ARCHIVE_PRIMARY_MODEL) return { code: 0, stdout: resultObj(ARCHIVE_PRIMARY_MODEL, 'API Error: 429 {"type":"error","error":{"status":429}}', true, 'error_api'), stderr: '' };
      return { code: 0, stdout: resultObj(ARCHIVE_FALLBACK_MODEL, 'deepseek ok'), stderr: '' };
    };
    let content = '';
    await withRunArchive({ runId: 'run-1', archiveBatchId: 'test-batch' }, async () => {
      content = (await provider.generate('测试提示词', { model: ARCHIVE_PRIMARY_MODEL })).content;
    });
    ok(content === 'deepseek ok', 'S1 429 → DeepSeek 重试成功');
    ok(state.calls.length === 2 && state.calls[0].model === ARCHIVE_PRIMARY_MODEL && state.calls[1].model === ARCHIVE_FALLBACK_MODEL, 'S1 调用序列 glm→deepseek');
    ok(state.calls[0].stdinLen === state.calls[1].stdinLen, 'S1 重试输入一致（同一输入）');
    const latch = latchContent();
    ok(latch?.switched429 === true && latch?.archiveBatchId === 'test-batch', 'S1 latch 记录 429 切换');
    ok(!latch?.switched529, 'S1 latch 未误记 529');
    const u1 = takeBellaUsage('run-1');
    ok(u1?.models[ARCHIVE_FALLBACK_MODEL] === 1 && !u1?.models[ARCHIVE_PRIMARY_MODEL], 'S1 bellaUsage.models 记实际执行模型');
    ok(u1?.fallback429 === 1 && u1?.fallback529 === 0, 'S1 fallback429=1');
    ok(u1?.host === 'unknown' || typeof u1?.host === 'string', 'S1 host 字段存在（离线无网关 env → unknown）');
    restore(dir);
    console.log();
  }

  // ---- 场景 2：latch 已切换 → 后续调用直连 DeepSeek（pre-switch）----
  {
    const dir = freshLatchDir();
    latchMarkSwitched('429');
    const { provider, state } = makeMock();
    state.script = (model) => {
      if (model === ARCHIVE_PRIMARY_MODEL) return { code: 0, stdout: '', stderr: 'should not be called' };
      return { code: 0, stdout: resultObj(ARCHIVE_FALLBACK_MODEL, 'preswitch ok'), stderr: '' };
    };
    let content = '';
    await withRunArchive({ runId: 'run-2', archiveBatchId: 'test-batch' }, async () => {
      content = (await provider.generate('第二批', {})).content;
    });
    ok(content === 'preswitch ok', 'S2 后续调用直连 DeepSeek');
    ok(state.calls.length === 1 && state.calls[0].model === ARCHIVE_FALLBACK_MODEL, 'S2 不再浪费一次 GLM 调用');
    const u2 = takeBellaUsage('run-2');
    ok(u2?.fallback429 === 0, 'S2 pre-switch 调用不计 fallback429（本次 run 未遇 429）');
    ok(u2?.models[ARCHIVE_FALLBACK_MODEL] === 1, 'S2 models 记 deepseek');
    restore(dir);
    console.log();
  }

  // ---- 场景 3：真实 529 → 切换重试成功 ----
  {
    const dir = freshLatchDir();
    const { provider, state } = makeMock();
    state.script = (model) => {
      if (model === ARCHIVE_PRIMARY_MODEL) return { code: 0, stdout: resultObj(ARCHIVE_PRIMARY_MODEL, 'API Error: 529 overloaded_error', true, 'error_api'), stderr: '' };
      return { code: 0, stdout: resultObj(ARCHIVE_FALLBACK_MODEL, 'ok after 529'), stderr: '' };
    };
    let content = '';
    await withRunArchive({ runId: 'run-3', archiveBatchId: 'test-batch' }, async () => {
      content = (await provider.generate('x', {})).content;
    });
    ok(content === 'ok after 529', 'S3 529 → 切换重试成功');
    ok(latchContent()?.switched529 === true, 'S3 latch 记录 529');
    const u3 = takeBellaUsage('run-3');
    ok(u3?.fallback529 === 1 && u3?.fallback429 === 0, 'S3 fallback529=1');
    restore(dir);
    console.log();
  }

  // ---- 场景 4：其它错误（500）→ 传播，不切 ----
  {
    const dir = freshLatchDir();
    const { provider, state } = makeMock();
    state.script = () => ({ code: 0, stdout: resultObj(ARCHIVE_PRIMARY_MODEL, 'API Error: 500 internal', true, 'error_api'), stderr: '' });
    let threw = false;
    await withRunArchive({ runId: 'run-4', archiveBatchId: 'test-batch' }, async () => {
      try { await provider.generate('x', {}); } catch { threw = true; }
    });
    ok(threw, 'S4 非 429/529 错误照常传播');
    ok(!existsSync(archiveLatchFile()), 'S4 未写 latch');
    const u4 = takeBellaUsage('run-4');
    ok(u4 === null, 'S4 无成功调用 → bellaUsage 为空');
    restore(dir);
    console.log();
  }

  // ---- 场景 5：成功正文含 429/529 数字 → 绝不误切 ----
  {
    const dir = freshLatchDir();
    const { provider, state } = makeMock();
    state.script = () => ({ code: 0, stdout: resultObj(ARCHIVE_PRIMARY_MODEL, '会议正文提到配额 429 和 529 都只是数字'), stderr: '' });
    let content = '';
    await withRunArchive({ runId: 'run-5', archiveBatchId: 'test-batch' }, async () => {
      content = (await provider.generate('x', {})).content;
    });
    ok(content.includes('429') && content.includes('529'), 'S5 成功正文原样返回');
    ok(state.calls.length === 1, 'S5 只调用一次（未误切重试）');
    ok(!existsSync(archiveLatchFile()), 'S5 未写 latch');
    const u5 = takeBellaUsage('run-5');
    ok(u5?.models[ARCHIVE_PRIMARY_MODEL] === 1 && u5?.fallback429 === 0 && u5?.fallback529 === 0, 'S5 models 记 glm，无切换计数');
    restore(dir);
    console.log();
  }

  // ---- 场景 6：DeepSeek 再限流 → 传播，不无限重试 ----
  {
    const dir = freshLatchDir();
    const { provider, state } = makeMock();
    state.script = (model) => ({ code: 0, stdout: resultObj(model, `API Error: 429 rate limited on ${model}`, true, 'error_api'), stderr: '' });
    let threw = false;
    await withRunArchive({ runId: 'run-6', archiveBatchId: 'test-batch' }, async () => {
      try { await provider.generate('x', {}); } catch { threw = true; }
    });
    ok(threw, 'S6 DeepSeek 再限流 → 传播');
    ok(state.calls.length === 2, 'S6 恰好 2 次调用（不无限重试）');
    ok(latchContent()?.switched429 === true, 'S6 第一次 429 仍记录 latch');
    const u6 = takeBellaUsage('run-6');
    ok(u6?.fallback429 === 1 && Object.keys(u6?.models ?? {}).length === 0, 'S6 fallback429=1、无成功调用模型');
    restore(dir);
    console.log();
  }

  // ---- 场景 7：无批次上下文（合成探针）→ 政策失效 ----
  {
    const dir = freshLatchDir();
    const { provider, state } = makeMock();
    state.script = () => ({ code: 0, stdout: resultObj(ARCHIVE_PRIMARY_MODEL, 'API Error: 429', true, 'error_api'), stderr: '' });
    let threw = false;
    try { await provider.generate('探针', {}); } catch { threw = true; }
    ok(threw, 'S7 探针遇 429 照常失败');
    ok(!existsSync(archiveLatchFile()), 'S7 探针不写 latch（不切正式批次）');
    restore(dir);
    console.log();
  }

  // ---- 场景 8：archiveBatchId 不匹配 → 政策失效 ----
  {
    const dir = freshLatchDir();
    latchMarkSwitched('529'); // latch 属于 test-batch
    const { provider, state } = makeMock();
    state.script = (model) => {
      if (model === ARCHIVE_PRIMARY_MODEL) return { code: 0, stdout: resultObj(ARCHIVE_PRIMARY_MODEL, 'API Error: 529', true, 'error_api'), stderr: '' };
      return { code: 0, stdout: resultObj(ARCHIVE_FALLBACK_MODEL, 'should not happen'), stderr: '' };
    };
    let threw = false;
    await withRunArchive({ runId: 'run-8', archiveBatchId: 'other-batch' }, async () => {
      try { await provider.generate('x', {}); } catch { threw = true; }
    });
    ok(threw, 'S8 批次不匹配 → 不切换');
    ok(state.calls.length === 1, 'S8 只调一次 GLM');
    restore(dir);
    console.log();
  }

  // ---- 场景 9：5 路并发 → latch 一次切换、per-run 统计隔离 ----
  {
    const dir = freshLatchDir();
    const { provider, state } = makeMock();
    const script529: MockReply = (model) => {
      void model;
      if (model === ARCHIVE_PRIMARY_MODEL) return { code: 0, stdout: resultObj(ARCHIVE_PRIMARY_MODEL, 'API Error: 429', true, 'error_api'), stderr: '' };
      return { code: 0, stdout: resultObj(ARCHIVE_FALLBACK_MODEL, 'concurrent ok'), stderr: '' };
    };
    state.script = async (model: string) => { await new Promise((r) => setTimeout(r, 20)); return script529(model); };
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        withRunArchive({ runId: `run-c${i}`, archiveBatchId: 'test-batch' }, async () => {
          const r = await provider.generate(`并发 ${i}`, {});
          return { content: r.content, model: r.model, usage: takeBellaUsage(`run-c${i}`) };
        }),
      ),
    );
    ok(results.every((r) => r.content === 'concurrent ok'), 'S9 5 路并发全部成功');
    ok(results.every((r) => r.model === ARCHIVE_FALLBACK_MODEL), 'S9 实际执行模型 = deepseek（可区分请求模型）');
    ok(results.every((r) => r.usage?.models[ARCHIVE_FALLBACK_MODEL] === 1), 'S9 per-run models 隔离');
    ok(results.every((r) => r.usage?.fallback429 === 1), 'S9 每 run fallback429=1');
    ok(state.calls.filter((c) => c.model === ARCHIVE_PRIMARY_MODEL).length === 5, 'S9 每路先试 GLM 一次');
    ok(latchContent()?.switched429 === true, 'S9 latch 记录切换');
    restore(dir);
    console.log();
  }

  // ---- 场景 10：非零退出 + stderr 结构化 429（wrapper gw_status 标记路径）----
  {
    const dir = freshLatchDir();
    const { provider, state } = makeMock();
    state.script = (model) => {
      if (model === ARCHIVE_PRIMARY_MODEL) return { code: 1, stdout: '', stderr: '[claude-cli-wrapper] gw_status=429\nAPI Error: 429 gateway' };
      return { code: 0, stdout: resultObj(ARCHIVE_FALLBACK_MODEL, 'ok after exit1'), stderr: '' };
    };
    let content = '';
    await withRunArchive({ runId: 'run-10', archiveBatchId: 'test-batch' }, async () => {
      content = (await provider.generate('x', {})).content;
    });
    ok(content === 'ok after exit1', 'S10 非零退出 + gw_status=429 → 切换重试成功');
    ok(latchContent()?.switched429 === true, 'S10 latch 记录');
    restore(dir);
    console.log();
  }

  // ---- 收尾 ----
  try { clearArchiveLatch(); } catch { /* noop */ }
  console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
