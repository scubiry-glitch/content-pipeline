// trial-agenda-items.ts — 议程项抽取试跑（💰 真实 LLM，不写库）
//
// 对一场会议跑 Stage 0 → Stage 1（stage1@v3，含 agendaItems），把骨架按议程项分组后输出 JSON，
// 用来和线上 /api/v1/meetings/:id/topics 的旧聚合结果对比。只读库，不创建 run、不落节点。
//
// 用法（在 api/ 下）：npx tsx src/scripts/trial-agenda-items.ts <meetingId> <out.json>

import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { query, closePool } from '../db/connection.js';
import { initLLMRouter } from '../providers/index.js';
import { createPipelineDeps, createPipelineDBAdapter } from '../modules/meeting-notes/adapters/pipeline.js';
import { prepareStagedInput } from '../modules/meeting-notes/runs/staged/stagedInput.js';
import { runStage1 } from '../modules/meeting-notes/runs/staged/stage1.js';

async function main() {
  const [meetingId, out] = process.argv.slice(2);
  if (!meetingId || !out) throw new Error('用法：trial-agenda-items.ts <meetingId> <out.json>');
  initLLMRouter();
  const deps = createPipelineDeps({
    db: createPipelineDBAdapter(query),
    experts: { invoke: async () => ({ success: false, error: 'trial-stub' }) } as any,
    expertApplication: { resolveForMeetingKind: () => null, shouldSkipExpertAnalysis: () => false } as any,
  });
  const raws: string[] = [];
  const llm = (deps as any).llm;
  const orig = llm.completeWithSystem.bind(llm);
  llm.completeWithSystem = async (sys: string, user: string, opts: any) => {
    const r = await orig(sys, user, { ...opts, maxTokens: Number(process.env.TRIAL_MAX_TOKENS ?? opts?.maxTokens ?? 6000) });
    raws.push(String(r));
    console.log(`LLM 输出 ${String(r).length} 字符，结尾：${String(r).slice(-80).replace(/\n/g, ' ')}`);
    return r;
  };
  const { asset, stage0 } = await prepareStagedInput(deps as any, meetingId);
  console.log(`会议：${asset.title} · ${stage0.turns?.length ?? '?'} turns · ${stage0.segments.length} 段`);
  const s1 = await runStage1(deps as any, { title: String(asset.title ?? ''), stage0 });
  console.log('stats', s1.stats, 'errors', s1.errors, 'consolidation', s1.consolidation);
  const sk = s1.skeleton;
  const kinds = ['decisions', 'stances', 'commitments', 'openQuestions', 'risks', 'assumptions', 'claims'] as const;
  const groups = (sk.agendaItems ?? []).map((t) => ({
    id: t.localId,
    title: t.title,
    anchorTurns: t.anchorTurns,
    ...Object.fromEntries(kinds.map((k) => [k, ((sk[k] ?? []) as any[]).filter((n) => n.topics?.includes(t.localId))])),
  }));
  const unassigned = Object.fromEntries(kinds.map((k) => [k, ((sk[k] ?? []) as any[]).filter((n) => !n.topics?.length)]));
  writeFileSync(out, JSON.stringify({ meetingId, title: asset.title, stats: s1.stats, consolidation: s1.consolidation, issues: s1.issues, raws, groups, unassigned, skeleton: sk }, null, 2));
  console.log(`写出 ${out}`);
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => closePool());
