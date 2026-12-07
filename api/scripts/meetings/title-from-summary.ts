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
import {
  TITLE_SYSTEM_PROMPT, buildTitlePrompt, composeTitle, needsTopicTitle, parseTopicTitles, pickTitleDate, summaryDigest,
} from '../../src/modules/meeting-notes/titles/summaryTitle.js';

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const ws = arg('workspace');
const limit = Number(arg('limit') ?? 0) || 0;
const propose = process.argv.includes('--propose');
const execute = process.argv.includes('--execute');
const BATCH = 15;

async function main() {
  if (!ws) throw new Error('--workspace <id> is required');
  const r = await query(
    `SELECT a.id::text AS id, a.title, v.meeting_date, a.metadata->>'filename' AS filename, a.metadata->>'occurred_at' AS occurred_at,
            a.metadata->'analysis'->'summary' AS summary
       FROM v_mn_meeting v JOIN assets a ON a.id::text = v.id::text
      WHERE a.workspace_id = $1::uuid AND (a.metadata->>'titleSource') IS DISTINCT FROM 'summary'
      ORDER BY v.meeting_date NULLS LAST, a.id`, [ws]);
  const generic = r.rows.filter((x: any) => needsTopicTitle(String(x.title ?? '')));
  const cands = generic.map((x: any) => ({ ...x, digest: summaryDigest(x.summary) })).filter((x: any) => x.digest);
  console.log(`${r.rows.length} 份会议文档；通用会议名 ${generic.length} 份，其中有分析摘要可起名 ${cands.length} 份`);
  const list = limit > 0 ? cands.slice(0, limit) : cands;
  if (!propose && !execute) {
    for (const c of list.slice(0, 20)) console.log(`  ${c.id.slice(0, 8)} ${String(c.title).slice(0, 40)}`);
    console.log('\n加 --propose 预览生成的标题（调 LLM、不写库），--execute 写入');
    return;
  }

  initLLMRouter({
    kimiApiKey: process.env.KIMI_API_KEY,
    claudeApiKey: process.env.CLAUDE_API_KEY || process.env.ANTHROPIC_API_KEY,
    openaiApiKey: process.env.OPENAI_API_KEY,
  });
  let calls = 0; let written = 0; let rejected = 0;
  for (let i = 0; i < list.length; i += BATCH) {
    const batch = list.slice(i, i + BATCH);
    // 提示词里用 1..N 的短编号：长 UUID 在批量输出里偶尔被模型改写，导致整批对不上
    const keys = batch.map((_: any, k: number) => String(k + 1));
    const raw = await routerLlm.completeWithSystem(TITLE_SYSTEM_PROMPT, buildTitlePrompt(batch.map((b: any, k: number) => ({ id: keys[k], digest: b.digest }))), {
      temperature: 0, maxTokens: 2000, responseFormat: 'json',
    });
    calls++;
    const titles = parseTopicTitles(raw, keys);
    for (const [k, b] of batch.entries()) {
      const topic = titles[keys[k]];
      if (!topic) { rejected++; console.log(`  ✗ ${b.id.slice(0, 8)} ${String(b.title).slice(0, 30)}（未生成合格标题，保持原样）`); continue; }
      const next = composeTitle(pickTitleDate({ title: b.title, filename: b.filename, occurredAt: b.occurred_at, meetingDate: b.meeting_date }), topic);
      console.log(`  ${b.id.slice(0, 8)} ${String(b.title).slice(0, 30)}  →  ${next}`);
      if (execute) {
        const u = await query(
          `UPDATE assets SET title = $3,
                  metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
                    'originalTitle', COALESCE(metadata->>'originalTitle', metadata->>'filename', title),
                    'titleSource', 'summary', 'titleTopic', $4::text)
            WHERE id::text = $1 AND workspace_id = $2::uuid AND (metadata->>'titleSource') IS DISTINCT FROM 'summary'`,
          [b.id, ws, next, topic]);
        written += u.rowCount ?? 0;
      }
    }
  }
  console.log(`\nLLM 调用 ${calls} 次；生成 ${list.length - rejected} 个，未合格 ${rejected} 个${execute ? `；写入 ${written}` : '（预览，未写库）'}`);
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
