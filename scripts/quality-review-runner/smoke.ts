// smoke.ts — 真实链路冒烟：ClaudeCliLLMProvider → 强制 Bella 包装器 → glm-5.3-flash
// 合成 prompt（无会议内容）；只打印模型/次数/退出状态等计数信息。
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const API_ROOT = '/Users/scubiry/worker/content-pipeline/api';
const { ClaudeCliLLMProvider } = await import(`${API_ROOT}/src/providers/claudeCliLlm.ts`);
const { withRunArchive, takeBellaUsage } = await import(`${API_ROOT}/src/lib/archiveBatch.ts`);

process.env.MN_ARCHIVE_BATCH_ID = '20261208-laptop';
process.env.MN_STAGED_CLAUDE_MODEL = 'glm-5.3-flash';
process.env.CLAUDE_CLI_BIN = '/Users/scubiry/worker/claude-cli-wrapper.sh';

const host = (() => {
  try {
    const s = JSON.parse(readFileSync(join(homedir(), '.claude', 'settings.json'), 'utf-8'));
    return new URL(String(s?.env?.ANTHROPIC_BASE_URL ?? '')).host;
  } catch { return 'unknown'; }
})();

const provider = new ClaudeCliLLMProvider();
const runId = 'smoke:wrapper-chain';
const t0 = Date.now();
const res = await withRunArchive({ runId, archiveBatchId: '20261208-laptop' }, () =>
  provider.generate('请只输出这个 JSON 对象，不要任何其他文字：{"schema":1,"ok":true,"echo":"selftest"}', {
    model: 'glm-5.3-flash',
    systemPrompt: '你是链路自检探针。只输出 JSON。',
    responseFormat: 'json',
  }));
const u = takeBellaUsage(runId);
console.log(`elapsed_ms=${Date.now() - t0}`);
console.log(`result.model=${res.model}`);
console.log(`result.usage=${JSON.stringify(res.usage ?? null)}`);
console.log(`bellaUsage=${JSON.stringify(u ? { host: u.host, models: u.models, f429: u.fallback429, f529: u.fallback529 } : null)}`);
console.log(`wrapperHost(from settings.json)=${host}`);
console.log(`content.parseOk=${(() => { try { const j = JSON.parse(String(res.content).replace(/^```(?:json)?|```$/g, '').trim()); return j?.schema === 1 && j?.ok === true; } catch { return false; } })()}`);
process.exit(0);
