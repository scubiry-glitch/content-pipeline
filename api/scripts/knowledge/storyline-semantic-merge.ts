// 故事线语义合并：同一项目里意思相同、说法不同的开放问题合成一条线（💰 每个项目 1 次 LLM，结果缓存）
//
//   npx tsx scripts/knowledge/storyline-semantic-merge.ts --scopes <id,id>            # 只用已有缓存重算（不调 LLM）
//   npx tsx scripts/knowledge/storyline-semantic-merge.ts --scopes <id,id> --execute  # 缓存未命中时调 LLM 分组后重算
//
// 只在本地开发库执行。成员只增不减；被合并的单条线标 merged_into，不删除。
import 'dotenv/config';
import { getClient } from '../../src/db/connection.js';
import { initLLMRouter } from '../../src/providers/index.js';
import { computeTopicLineage } from '../../src/modules/meeting-notes/axes/knowledge/topicLineageComputer.js';
import { getDomainCausality } from '../../src/modules/content-library/storylines/causalityRepository.js';
import { routerLlm } from '../../src/modules/content-library/storylines/routerLlm.js';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const scopes = (arg('scopes') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const execute = process.argv.includes('--execute');

async function main() {
  if (scopes.length === 0) throw new Error('--scopes is required');
  if (execute) {
    initLLMRouter({
      kimiApiKey: process.env.KIMI_API_KEY,
      claudeApiKey: process.env.CLAUDE_API_KEY || process.env.ANTHROPIC_API_KEY,
      openaiApiKey: process.env.OPENAI_API_KEY,
    });
  }
  const db = await getClient();
  try {
    const { rows } = await db.query(
      `SELECT id::text, kind, name, workspace_id::text FROM mn_scopes WHERE id = ANY($1::uuid[])`, [scopes]);
    for (const s of rows) {
      const r = await computeTopicLineage({ db } as any, { scopeId: s.id, scopeKind: s.kind } as any,
        execute ? { semanticLlm: routerLlm } : {});
      console.log(`\n== ${s.name} (${s.id.slice(0, 8)})：写入 ${r.created} 条，LLM 调用 ${r.semanticLlmCalls ?? 0} 次，语义组 ${r.semanticGroups ?? 0} 个`);
      const lines = await db.query(
        `SELECT topic, mention_count, jsonb_array_length(lineage_chain) events,
                (SELECT string_agg(DISTINCT to_char((e->>'at')::timestamptz AT TIME ZONE 'Australia/Sydney', 'MM-DD'), ' → ' ORDER BY to_char((e->>'at')::timestamptz AT TIME ZONE 'Australia/Sydney', 'MM-DD')) FROM jsonb_array_elements(lineage_chain) e) dates
           FROM v_content_storyline_lineage
          WHERE workspace_id = $1::uuid AND scope_id = $2::uuid AND mention_count >= 2
          ORDER BY mention_count DESC, topic`, [s.workspace_id, s.id]);
      console.log(`跨会议的线 ${lines.rows.length} 条：`);
      for (const l of lines.rows) console.log(`  [${l.mention_count} 场] ${l.topic}  （${l.dates}）`);
      const dom = await getDomainCausality(db as any, s.workspace_id, s.id);
      console.log(`域形态：${dom.shape}（有跨度的线 ${dom.lines.length}，单点线 ${dom.pointLines.length}，交接 ${dom.handoffs.length}）`);
    }
  } finally {
    db.release();
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
