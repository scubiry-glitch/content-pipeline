// 分组建议（ADR-006 阶段 2b）：手动刷新或评估。
//   缺省：只读预演，算出哪些会议会得到哪些建议，不写库
//   --apply：写入待确认建议（来源记为 manual），人工决定过的不动
//   --eval：对已绑定项目 / 相关方的会议回放（留一法），看首选、前三命中率；回填后应重跑
// 用法：npx tsx src/scripts/scope-suggest.ts --workspace default [--apply | --eval] [--meeting <uuid>] [--show 20]
import 'dotenv/config';
import { parseArgs } from 'node:util';
import { closePool, getClient } from '../db/connection.js';
import { loadMeetingTexts, loadSuggestInputs, MIN_SUGGEST_SCORE, refreshScopeSuggestions } from '../modules/meeting-notes/scope/suggestRepository.js';
import { buildSuggestContext, evaluateSuggestions, type KindEvaluation } from '../modules/meeting-notes/scope/suggestScorer.js';
import { knowledgeLines, refreshWorkspaceSuggestions } from '../modules/meeting-notes/scope/suggestTriggers.js';

const pct = (x: number, d: number) => (d ? `${Math.round((x / d) * 100)}%` : '-');
const KIND_LABEL = { project: '项目', client: '相关方' } as const;

function printEvaluation(title: string, r: Record<'project' | 'client', KindEvaluation>) {
  console.log(title);
  for (const kind of ['project', 'client'] as const) {
    const e = r[kind];
    const buckets = e.leadBuckets.map((b) => `${b.label} ${b.count} 场 / 首选命中 ${pct(b.hits, b.count)}`).join('；');
    console.log(`  ${KIND_LABEL[kind]}：样本 ${e.samples}｜有建议 ${pct(e.covered, e.samples)}｜首选命中 ${pct(e.top1, e.samples)}｜前三命中 ${pct(e.top3, e.samples)}`);
    console.log(`    按领先倍数：${buckets}`);
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      workspace: { type: 'string' }, apply: { type: 'boolean' }, eval: { type: 'boolean' },
      meeting: { type: 'string' }, show: { type: 'string' },
    },
  });
  if (!values.workspace) throw new Error('请指定 --workspace <工作区 slug>');
  if (values.apply && values.eval) throw new Error('--apply 与 --eval 不能同时用');
  const meetingIds = values.meeting ? [values.meeting] : undefined;
  const client = await getClient();
  let workspaceId: string;
  let discard = true;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const found = await client.query('SELECT id::text AS id FROM workspaces WHERE slug=$1', [values.workspace]);
    if (!found.rowCount) throw new Error('工作区不存在');
    workspaceId = found.rows[0].id;
    await client.query("SELECT set_config('app.workspace_id',$1,true)", [workspaceId]);
    if (values.eval) {
      const ctx = buildSuggestContext(await loadSuggestInputs(client, workspaceId, knowledgeLines));
      const meetings = await loadMeetingTexts(client, workspaceId, meetingIds ?? null);
      printEvaluation('不设最低分：', evaluateSuggestions(ctx, meetings));
      printEvaluation(`最低分 ${MIN_SUGGEST_SCORE}（线上口径）：`, evaluateSuggestions(ctx, meetings, { minScore: MIN_SUGGEST_SCORE }));
    } else if (!values.apply) {
      const r = await refreshScopeSuggestions(client, workspaceId, { source: 'manual', apply: false, meetingIds, loadLines: knowledgeLines });
      console.log(JSON.stringify({ preview: true, workspace: values.workspace, meetings: r.meetings, suggested: r.suggested, rows: r.rows.length }));
      for (const row of r.rows.slice(0, Number(values.show ?? 20)))
        console.log(`  ${row.meetingId.slice(0, 8)} ${KIND_LABEL[row.kind]} #${row.rank} ${row.scopeId.slice(0, 8)} ${row.score.toFixed(2)} ｜ ${row.reasons.map((x) => x.text).join(' / ')}`);
    }
    await client.query('COMMIT');
    discard = false;
  } finally {
    client.release(discard);
  }
  if (values.apply) {
    const { rows, ...counts } = await refreshWorkspaceSuggestions(workspaceId, { source: 'manual', meetingIds });
    console.log(JSON.stringify({ preview: false, workspace: values.workspace, ...counts, rows: rows.length }));
  }
}
main().finally(closePool).catch((error) => { console.error(error.message); process.exitCode = 1; });
