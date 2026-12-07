// probe-prompt-cache.ts — 验证各 LLM 通路的 prompt cache 是否真的可用（💰 每个 provider 2 次小调用）
//
// 用法（在 api/ 下）：
//   npx tsx src/scripts/probe-prompt-cache.ts                      # 探测所有已注册 provider（含 claude CLI）
//   npx tsx src/scripts/probe-prompt-cache.ts --providers zhipu,claude-cli --lines 600
//   --no-claude-cli   不探测 claude CLI；--out <path> 报告路径（默认 docs/prompt-cache-probe-<日期>.md）
//
// 判定：hit（第 2 次缓存读 ≥ 前缀一半）/ partial / miss / unreported（provider 不报告缓存字段）/ error。
// 结论用于决定 MN_STAGED_LLM 和 Stage 3 预热开关（见 03-architecture/ADR/005-execution-progress.md）。

import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { initLLMRouter } from '../providers/index.js';
import { ClaudeCliLLMProvider } from '../providers/claudeCliLlm.js';
import { probeProvider, renderProbeReport, type ProbeResult } from '../providers/cacheProbe.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const router = initLLMRouter();
if (!process.argv.includes('--no-claude-cli') && !router.getProvider('claude-cli')) {
  router.registerProvider(new ClaudeCliLLMProvider());
}
const SKIP = new Set(['codex', 'claude-code']); // 本地 CLI 代理 / 环境探测类，不参与
const wanted = arg('providers')?.split(',').map((s) => s.trim()).filter(Boolean)
  ?? router.getAvailableProviders().filter((p) => !SKIP.has(p));
const lines = Number(arg('lines') ?? 600);

async function main(): Promise<void> {
const results: ProbeResult[] = [];
for (const p of wanted) {
  process.stdout.write(`probe ${p} … `);
  const r = await probeProvider(router, p, { lines, nonce: randomUUID() });
  console.log(`${r.verdict}  first=${JSON.stringify(r.first)} second=${JSON.stringify(r.second)}${r.error ? ` error=${r.error}` : ''}`);
  results.push(r);
}

const date = new Date().toISOString().slice(0, 10);
const out = resolve(arg('out') ?? `docs/prompt-cache-probe-${date}.md`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, renderProbeReport(results, date));
console.log(`\n报告：${out}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
