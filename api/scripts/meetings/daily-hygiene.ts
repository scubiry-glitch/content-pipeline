// 手动跑一次“会议每日整理”（与 04:00 定时任务同一逻辑）：同场会议识别 → 通用标题起名 → 议题线语义合并。
// 💰 起名每 15 场 1 次 LLM；语义合并只在问题集合变化时调 LLM。结果写 mn_hygiene_daily（同一天覆盖）。
//
//   npx tsx scripts/meetings/daily-hygiene.ts                    # 所有有会议的工作区
//   npx tsx scripts/meetings/daily-hygiene.ts --workspace <id>   # 只跑一个
import 'dotenv/config';
import { query } from '../../src/db/connection.js';
import { initLLMRouter } from '../../src/providers/index.js';
import { routerLlm } from '../../src/modules/content-library/index.js';
import { runMeetingHygiene } from '../../src/modules/meeting-notes/hygiene/dailyHygiene.js';

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; };

async function main() {
  initLLMRouter({
    kimiApiKey: process.env.KIMI_API_KEY,
    claudeApiKey: process.env.CLAUDE_API_KEY || process.env.ANTHROPIC_API_KEY,
    openaiApiKey: process.env.OPENAI_API_KEY,
  });
  const ws = arg('workspace');
  const res = await runMeetingHygiene({ db: { query } as any, llm: routerLlm as any, workspaceIds: ws ? [ws] : undefined });
  console.log(JSON.stringify(res.map((r) => ({ ws: r.workspaceId.slice(0, 8), status: r.status, sameMeeting: r.sameMeeting, titles: r.titles, storylines: r.storylines, llm: r.llmCalls, errors: r.errors })), null, 1));
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
