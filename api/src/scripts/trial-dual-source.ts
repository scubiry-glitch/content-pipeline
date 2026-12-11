// trial-dual-source.ts — 逐字稿 + 纪要对账试跑（G6.2，💰 真实 LLM，不写库）
//
// 对逐字稿跑 Stage 0 → Stage 1（结果缓存到 <out>.stage1.json，再跑时复用），
// 再用纪要做一次对账调用，输出 covered / additions / conflicts。只读库。
//
// 用法（在 api/ 下）：npx tsx src/scripts/trial-dual-source.ts <逐字稿 meetingId> <纪要 meetingId> <out.json>

import 'dotenv/config';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { query, closePool } from '../db/connection.js';
import { initLLMRouter } from '../providers/index.js';
import { createPipelineDeps, createPipelineDBAdapter } from '../modules/meeting-notes/adapters/pipeline.js';
import { prepareStagedInput } from '../modules/meeting-notes/runs/staged/stagedInput.js';
import { runStage1, type MergedSkeleton } from '../modules/meeting-notes/runs/staged/stage1.js';
import { reconcileSummary } from '../modules/meeting-notes/runs/staged/summaryReconcile.js';

async function main() {
  const [transcriptId, summaryId, out] = process.argv.slice(2);
  if (!transcriptId || !summaryId || !out) throw new Error('用法：trial-dual-source.ts <逐字稿 id> <纪要 id> <out.json>');
  initLLMRouter();
  const deps = createPipelineDeps({
    db: createPipelineDBAdapter(query),
    experts: { invoke: async () => ({ success: false, error: 'trial-stub' }) } as any,
    expertApplication: { resolveForMeetingKind: () => null, shouldSkipExpertAnalysis: () => false } as any,
  });
  const cache = `${out}.stage1.json`;
  let title: string;
  let skeleton: MergedSkeleton;
  if (existsSync(cache)) {
    ({ title, skeleton } = JSON.parse(readFileSync(cache, 'utf8')));
    console.log(`复用 Stage 1 缓存 ${cache}`);
  } else {
    const { asset, stage0 } = await prepareStagedInput(deps as any, transcriptId);
    title = String(asset.title ?? '');
    console.log(`逐字稿：${title} · ${stage0.turns.length} turns · ${stage0.segments.length} 段`);
    const s1 = await runStage1(deps as any, { title, stage0 });
    console.log('stage1', s1.stats, s1.errors);
    skeleton = s1.skeleton;
    writeFileSync(cache, JSON.stringify({ title, skeleton }, null, 2));
  }
  const r = await query(`SELECT title, content FROM assets WHERE id::text = $1`, [summaryId]);
  const summary = String(r.rows[0]?.content ?? '');
  console.log(`纪要：${r.rows[0]?.title} · ${summary.length} 字`);
  const t0 = Date.now();
  const rec = await reconcileSummary(deps as any, { title, skeleton, summary });
  console.log(`对账 ${Date.now() - t0}ms · covered ${rec.covered.length} · additions ${rec.additions.length} · conflicts ${rec.conflicts.length} · issues ${rec.issues.length}`, rec.error ?? '');
  const byId = new Map<string, string>();
  for (const k of ['decisions', 'commitments', 'assumptions', 'openQuestions', 'risks', 'claims'] as const) {
    for (const n of (skeleton[k] ?? []) as any[]) byId.set(n.localId, n.title ?? n.text);
  }
  const agendaTitle = new Map((skeleton.agendaItems ?? []).map((a) => [a.localId, a.title]));
  writeFileSync(out, JSON.stringify({
    transcriptId, summaryId, title,
    skeletonCounts: Object.fromEntries(Object.entries(skeleton).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, (v as unknown[]).length])),
    ...rec,
    additionsView: rec.additions.map((a) => ({ ...a, topicTitle: a.topic ? agendaTitle.get(a.topic) : `新：${a.newTopic}` })),
    conflictsView: rec.conflicts.map((c) => ({ ...c, nodeText: byId.get(c.nodeId) })),
  }, null, 2));
  console.log(`写出 ${out}`);
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => closePool());
