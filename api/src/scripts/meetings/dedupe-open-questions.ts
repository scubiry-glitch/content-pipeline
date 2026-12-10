// dedupe-open-questions.ts — 全库开放问题去重（mn_open_questions, source='llm_extracted'，同会内语义去重）
//
// 背景：每月 1 日 library 重算曾对每场会议重跑开放问题抽取，只有全文精确去重，
// LLM 每次换措辞 → 同一问题每月多一行。本脚本用模型做同会内语义分组，软删重复行
// （node_status='retracted'，同 runs/nodeIdentity.ts 口径），引用迁移到保留行，可按批次回滚。
//
// 用法：
//   npx tsx src/scripts/meetings/dedupe-open-questions.ts                     # 默认 dry-run，问题最多的前 20 场
//   npx tsx src/scripts/meetings/dedupe-open-questions.ts --top 50            # 前 50 场
//   npx tsx src/scripts/meetings/dedupe-open-questions.ts --meetings 8226c3bb # 指定会议（id 前缀）
//   npx tsx src/scripts/meetings/dedupe-open-questions.ts --apply --plan <file>  # 执行已确认的计划
//   npx tsx src/scripts/meetings/dedupe-open-questions.ts --rollback qdedupe-20261210-1530
//
// 只处理 source='llm_extracted'；manual_import / staged / restored 一律不动（仅作对照）。
import 'dotenv/config';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { llmConfigFromEnv, callLlm, type LlmUsage } from './question-dedupe/llm.js';
import {
  collapseExact, ngramClusters, buildJudgePrompt, parseJudgement, planMeeting, JUDGE_SYSTEM,
  type CandidateCluster, type MeetingPlan, type QRow,
} from './question-dedupe/group.js';
import { loadMeetings, applyMeetingPlan, rollbackBatch, verifyCounts, loadRefCounts } from './question-dedupe/store.js';

const argv = process.argv.slice(2);
const arg = (name: string): string | null => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};
const has = (name: string) => argv.includes(name);
const APPLY = has('--apply');
const PLAN_FILE = arg('--plan');
const TOP_N = Number(arg('--top') ?? 20);
const MIN_CONF = (arg('--min-confidence') as 'high' | 'medium') ?? 'high';
const CLUSTER_THRESHOLD = Number(arg('--threshold') ?? 0.25);
const MEETING_PREFIXES = arg('--meetings') ? arg('--meetings')!.split(',').map((s) => s.trim()).filter(Boolean) : undefined;

const sydney = (d: Date | string = new Date()) =>
  new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Sydney', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(d));

const dataDir = path.join(os.homedir(), 'content-pipeline-data');
function writeDataFile(name: string, data: unknown): string {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, name);
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
  return file;
}

interface MeetingReport {
  meetingId: string;
  title: string;
  rows: number;
  exactGroups: number;
  semanticGroups: number;
  toRetract: number;
  manualFlagged: number;
  judgeErrors: string[];
  usage: LlmUsage;
  durationMs: number;
  error?: string;
}

async function judgeMeeting(cfg: ReturnType<typeof llmConfigFromEnv>, load: Awaited<ReturnType<typeof loadMeetings>>[number]) {
  const items = collapseExact(load.rows);
  const clusters = ngramClusters(items, { threshold: CLUSTER_THRESHOLD });
  if (!clusters.length) {
    return planMeeting(load.meetingId, load.workspaceId, load.rows, clusters, { groups: [], manualMatches: [], errors: [] }, { inputTokens: 0, outputTokens: 0 }, 0);
  }
  // 批量送审：每批 maxClustersPerCall 簇，合并各批结果
  const groups = [];
  const manualMatches = [];
  const errors: string[] = [];
  const usage = { inputTokens: 0, outputTokens: 0 };
  let durationMs = 0;
  for (let off = 0; off < clusters.length; off += 8) {
    const batch = clusters.slice(off, off + 8);
    const prompt = buildJudgePrompt(batch, load.manualRefs);
    const res = await callLlm(cfg, { system: JUDGE_SYSTEM, user: prompt.user, maxTokens: 8_000 });
    const judged = parseJudgement(res.text, batch, load.manualRefs, { minConfidence: MIN_CONF });
    groups.push(...judged.groups);
    manualMatches.push(...judged.manualMatches);
    errors.push(...judged.errors);
    usage.inputTokens += res.usage.inputTokens;
    usage.outputTokens += res.usage.outputTokens;
    durationMs += res.durationMs;
    await new Promise((r) => setTimeout(r, 400));
  }
  return planMeeting(load.meetingId, load.workspaceId, load.rows, clusters, { groups, manualMatches, errors }, usage, durationMs);
}

async function main() {
  const cfg = llmConfigFromEnv();
  console.log(`[question-dedupe] 模式=${has('--rollback') ? 'ROLLBACK' : APPLY ? 'APPLY' : 'DRY-RUN'} 精度阈值=${MIN_CONF} 模型=${cfg.model} 时间=${sydney()}`);

  if (has('--rollback')) {
    const batchId = arg('--rollback') as string;
    const out = await rollbackBatch(batchId);
    console.log(`[rollback ${batchId}] 恢复行=${out.restored} 引用回迁=${out.refsRestored} 成员回迁=${out.membersRestored} keeper清理=${out.keeperMetaCleaned}`);
    console.log(JSON.stringify(await verifyCounts(), null, 1));
    return;
  }

  if (APPLY && !PLAN_FILE) {
    console.error('--apply 必须配 --plan <计划文件>（防误跑全量）。先跑 dry-run 生成计划，确认后用同一份文件执行。');
    process.exit(2);
  }

  if (APPLY && PLAN_FILE) {
    const plan = JSON.parse(fs.readFileSync(PLAN_FILE, 'utf8')) as { batchId: string; meetings: MeetingPlan[] };
    const before = await verifyCounts();
    let retracted = 0;
    const perMeeting = [];
    for (const m of plan.meetings) {
      const r = await applyMeetingPlan(m, plan.batchId);
      retracted += r.retracted;
      perMeeting.push(r);
      console.log(`  会 ${m.meetingId.slice(0, 8)}: 撤回 ${r.retracted}, 引用迁移 ${r.refsMoved}（撤边 ${r.refsRetracted}）, 成员迁移 ${r.membersMoved}/删 ${r.membersDeleted}`);
    }
    const backup = { batchId: plan.batchId, appliedAt: sydney(), perMeeting, plan };
    const backupFile = writeDataFile(`question-dedupe-${plan.batchId}.json`, backup);
    console.log(`撤回 ${retracted} 行；备份（含全量计划）→ ${backupFile}`);
    console.log('核验（执行后）:', JSON.stringify(await verifyCounts(), null, 1), '\n执行前:', JSON.stringify(before));
    return;
  }

  // ---- dry-run / 试跑 ----
  const loads = await loadMeetings({ meetingPrefixes: MEETING_PREFIXES, topN: TOP_N });
  console.log(`命中会议 ${loads.length} 场，共 ${loads.reduce((n, l) => n + l.rows.length, 0)} 条活跃 llm_extracted 问题`);
  const reports: MeetingReport[] = [];
  const plans: MeetingPlan[] = [];
  const totals = { inputTokens: 0, outputTokens: 0, durationMs: 0, clusters: 0 };
  for (const load of loads) {
    const base: MeetingReport = {
      meetingId: load.meetingId, title: load.meetingTitle.slice(0, 40), rows: load.rows.length,
      exactGroups: 0, semanticGroups: 0, toRetract: 0, manualFlagged: 0, judgeErrors: [],
      usage: { inputTokens: 0, outputTokens: 0 }, durationMs: 0,
    };
    try {
      const plan = await judgeMeeting(cfg, load);
      plans.push(plan);
      base.exactGroups = plan.semanticGroups.filter((g) => g.modelReason.includes('确定性精确去重')).length;
      base.semanticGroups = plan.semanticGroups.length - base.exactGroups;
      base.toRetract = plan.semanticGroups.reduce((n, g) => n + g.retractRowIds.length, 0);
      base.manualFlagged = plan.manualMatches.length;
      base.judgeErrors = plan.judgeErrors;
      base.usage = plan.usage;
      base.durationMs = plan.durationMs;
    } catch (e) {
      base.error = (e as Error).message.slice(0, 200);
    }
    totals.inputTokens += base.usage.inputTokens;
    totals.outputTokens += base.usage.outputTokens;
    totals.durationMs += base.durationMs;
    totals.clusters += (plans.at(-1)?.clusterCount ?? 0);
    reports.push(base);
    console.log(
      `  ${load.meetingId.slice(0, 8)} 「${base.title}」 ${base.rows}行 → 撤回${base.toRetract}（精确${base.exactGroups}+语义${base.semanticGroups}组, manual等价${base.manualFlagged}）` +
        (base.error ? ` ❌ ${base.error}` : ` [${(base.usage.inputTokens + base.usage.outputTokens).toLocaleString()} tok, ${(base.durationMs / 1000).toFixed(1)}s]`),
    );
  }

  const batchId = `qdedupe-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${new Date().toTimeString().slice(0, 5).replace(':', '')}`;
  const allRowIds = [...new Set(plans.flatMap((p) => p.semanticGroups.flatMap((g) => g.retractRowIds)))];
  const refCounts = await loadRefCounts(allRowIds);
  const report = {
    batchId, mode: 'dry-run', at: sydney(), model: cfg.model, minConfidence: MIN_CONF, clusterThreshold: CLUSTER_THRESHOLD,
    meetings: reports, totals, refCounts,
    sample: plans.slice(0, 5).map((p) => ({
      meetingId: p.meetingId,
      groups: p.semanticGroups.map((g) => ({
        keeper: g.keeperRowId, retract: g.retractRowIds, confidence: g.confidence, reason: g.modelReason,
      })),
    })),
  };
  const reportFile = writeDataFile(`question-dedupe-report-${batchId}.json`, report);
  const planFile = writeDataFile(`question-dedupe-plan-${batchId}.json`, { batchId, meetings: plans });
  console.log(`\n合计：会议 ${reports.length}，问题 ${reports.reduce((n, r) => n + r.rows, 0)}，拟撤回 ${allRowIds.length}，` +
    `manual 等价 ${reports.reduce((n, r) => n + r.manualFlagged, 0)}`);
  console.log(`引用面：mn_relations ${refCounts.relations} 条、storyline 成员 ${refCounts.members} 行`);
  console.log(`LLM：输入 ${totals.inputTokens.toLocaleString()} tok / 输出 ${totals.outputTokens.toLocaleString()} tok / ${(totals.durationMs / 1000).toFixed(0)}s`);
  console.log(`报告 → ${reportFile}\n计划 → ${planFile}（确认后：--apply --plan ${planFile}）`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error('[question-dedupe] 失败:', (e as Error).message);
    process.exit(1);
  },
);
