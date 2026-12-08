// 用分析摘要给“通用会议名”（快速会议 / 预定的会议 / 个人会议室 / 录音 …）起主题标题。💰 每 15 场 1 次 LLM。
// 具体标题不动；原标题备份到 metadata.originalTitle（与 rename-meeting-titles.ts 同字段，可回滚），metadata.titleSource='summary'。
//
//   npx tsx scripts/meetings/title-from-summary.ts --workspace <id>                       # 只列候选（不调 LLM）
//   npx tsx scripts/meetings/title-from-summary.ts --workspace <id> --propose [--limit N] # 调 LLM 生成并打印，不写库
//   npx tsx scripts/meetings/title-from-summary.ts --workspace <id> --execute [--limit N] # 调 LLM 并写入
//   回滚：UPDATE assets SET title = metadata->>'originalTitle', metadata = metadata - 'titleSource' - 'titleTopic'
//         WHERE metadata->>'titleSource' = 'summary';
import 'dotenv/config';
import { query } from '../../src/db/connection.js';
import { initLLMRouter } from '../../src/providers/index.js';
import { routerLlm } from '../../src/modules/content-library/storylines/routerLlm.js';
import { applySummaryTitles } from '../../src/modules/meeting-notes/titles/applySummaryTitles.js';

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const ws = arg('workspace');
const limit = Number(arg('limit') ?? 0) || 0;
const propose = process.argv.includes('--propose');
const execute = process.argv.includes('--execute');

async function main() {
  if (!ws) throw new Error('--workspace <id> is required');
  if (propose || execute) {
    initLLMRouter({
      kimiApiKey: process.env.KIMI_API_KEY,
      claudeApiKey: process.env.CLAUDE_API_KEY || process.env.ANTHROPIC_API_KEY,
      openaiApiKey: process.env.OPENAI_API_KEY,
    });
  }
  const r = await applySummaryTitles({ query }, ws, { llm: propose || execute ? routerLlm : undefined, execute, limit });
  console.log(`${r.meetings} 份会议文档；通用会议名 ${r.generic} 份，其中有分析摘要可起名 ${r.candidates} 份`);
  if (!propose && !execute) {
    console.log('\n加 --propose 预览生成的标题（调 LLM、不写库），--execute 写入');
    return;
  }
  for (const x of r.renamed) console.log(`  ${x.id.slice(0, 8)} ${x.title.slice(0, 30)}  →  ${x.next}`);
  for (const x of r.rejected) console.log(`  ✗ ${x.id.slice(0, 8)} ${x.title.slice(0, 30)}（未生成合格标题，保持原样）`);
  console.log(`\nLLM 调用 ${r.llmCalls} 次；生成 ${r.renamed.length} 个，未合格 ${r.rejected.length} 个${execute ? `；写入 ${r.written}` : '（预览，未写库）'}`);
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
