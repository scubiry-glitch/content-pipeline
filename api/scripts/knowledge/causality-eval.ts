// ADR-006 P5.2 · 因果 B 真实 LLM 评估（💰，最多 5 条线）
//
//   npx tsx scripts/knowledge/causality-eval.ts --scopes <id,id>               # 只列候选线（不写库、不调 LLM）
//   npx tsx scripts/knowledge/causality-eval.ts --scopes <id,id> --recompute   # 先按现有会议关系重算议题谱系（App 2 只增不减，无 LLM）
//   npx tsx scripts/knowledge/causality-eval.ts --scopes <id,id> --execute     # 对最多 --max 条线调用真实 LLM，并复跑一遍验证缓存命中
//
// 只在本地开发库执行。
import 'dotenv/config';
import { getClient } from '../../src/db/connection.js';
import { initLLMRouter } from '../../src/providers/index.js';
import { computeTopicLineage } from '../../src/modules/meeting-notes/axes/knowledge/topicLineageComputer.js';
import { getLineCausality } from '../../src/modules/content-library/storylines/causalityRepository.js';
import { explainLineCausality, getDomainCausalGraph } from '../../src/modules/content-library/storylines/causalityExplain.js';
import { routerLlm } from '../../src/modules/content-library/storylines/routerLlm.js';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const scopes = (arg('scopes') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const max = Math.min(Number(arg('max') ?? 5) || 5, 5);
const recompute = process.argv.includes('--recompute');
const execute = process.argv.includes('--execute');

async function main() {
  if (scopes.length === 0) throw new Error('--scopes is required');
  const db = await getClient();
  try {
    const { rows: scopeRows } = await db.query(
      `SELECT id::text, kind, workspace_id::text FROM mn_scopes WHERE id = ANY($1::uuid[])`, [scopes]);
    if (recompute) {
      for (const s of scopeRows) {
        const r = await computeTopicLineage({ db } as any, { scopeId: s.id, scopeKind: s.kind } as any);
        console.log(`recompute ${s.id}: upserted ${r.created}, skipped ${r.skipped}`);
      }
    }

    const candidates: Array<{ ws: string; id: string; label: string; edges: number }> = [];
    for (const s of scopeRows) {
      const { rows } = await db.query(
        `SELECT id::text, label FROM content_storylines WHERE workspace_id = $1 AND scope_id = $2`, [s.workspace_id, s.id]);
      for (const l of rows) {
        const c = await getLineCausality(db, s.workspace_id, l.id);
        if (c && c.edges.length > 0) candidates.push({ ws: s.workspace_id, id: l.id, label: l.label, edges: c.edges.length });
      }
      const g = await getDomainCausalGraph(db, s.workspace_id, s.id);
      console.log(`scope ${s.id}: shape=${g.shape}, spanned lines=${g.nodes.length}, point lines=${g.pointLines.length}, handoffs=${g.edges.length}`);
    }
    candidates.sort((a, b) => b.edges - a.edges || (a.id < b.id ? -1 : 1));
    const picked = candidates.slice(0, max);
    console.log(`lines with edges: ${candidates.length}; picked ${picked.length}`);
    for (const p of picked) console.log(`  - ${p.id} · ${p.edges} edges · ${p.label}`);
    if (!execute) return;

    initLLMRouter({
      kimiApiKey: process.env.KIMI_API_KEY,
      claudeApiKey: process.env.CLAUDE_API_KEY || process.env.ANTHROPIC_API_KEY,
      openaiApiKey: process.env.OPENAI_API_KEY,
    });
    let calls = 0;
    for (const pass of [1, 2]) {
      for (const p of picked) {
        const t = Date.now();
        const r = await explainLineCausality(db, routerLlm, p.ws, p.id);
        calls += r?.llmCalls ?? 0;
        console.log(`pass ${pass} · ${p.label}: ${r?.status} · llmCalls=${r?.llmCalls} · ${Date.now() - t}ms${r?.error ? ` · ${r.error}` : ''}`);
        if (pass === 1) for (const e of r?.edges ?? []) console.log(`     ${e.kind} (+${e.lagDays}d): ${e.mechanism ?? '—'} [${e.confidence ?? '-'}]`);
      }
    }
    console.log(`total LLM calls: ${calls}`);
  } finally {
    db.release();
  }
}

main().then(() => process.exit(0)).catch((e) => {
  console.error(e);
  process.exit(1);
});
