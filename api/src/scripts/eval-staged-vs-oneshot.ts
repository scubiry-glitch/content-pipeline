// eval-staged-vs-oneshot.ts — ADR-005 G1.6 · staged vs oneshot A/B 评估（💰 真实 LLM，最多 5 场）
//
// - staged：对每场会议真实跑 Stage 0 → 1 → 4 → 1.5（runStagedMode），会新建一条 mn_runs（metadata.eval='G1.6'），
//   节点以 source='staged' 写入**本地库**（与 llm_extracted 平行，不覆盖 oneshot 数据）
// - oneshot：**不重跑**，读库里该会议最近一次成功的 api-oneshot 运行（metadata 里的 token / 调用数 / oneshotRaw）
// - 报告写到 api/docs/staged-eval-<日期>.md
//
// 用法（在 api/ 下）：
//   npx tsx src/scripts/eval-staged-vs-oneshot.ts --list                 # 只列候选，不调用 LLM
//   npx tsx src/scripts/eval-staged-vs-oneshot.ts --meetings id1,id2     # 指定会议（≤5）
//   npx tsx src/scripts/eval-staged-vs-oneshot.ts                        # 自动选：有 oneshot 结果的会议里按字数取 5 场
//
// G4.5 --full：staged 跑完整流水线 Stage 0 → 1 → 4 → 1.5 → (2 ∥ 3) → 5 + L3 传播。每场会议在**单独的事务里执行并 ROLLBACK**
// （真实 LLM 调用照常发生，但本地库不留任何写入；--keep 才提交）；Stage 5 的 wiki 写到临时目录（不碰 data/content-wiki）。
// 报告写 api/docs/staged-eval-final-<日期>.md。

import 'dotenv/config';
import { writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import type pg from 'pg';
import { query, closePool, getClient } from '../db/connection.js';
import { propagateRelationChange } from '../modules/meeting-notes/l3/propagation.js';
import { initLLMRouter } from '../providers/index.js';
import {
  createPipelineDeps,
  createPipelineDBAdapter,
  llmUsageStorage,
  type LLMUsageCounter,
} from '../modules/meeting-notes/adapters/pipeline.js';
import { runStagedMode } from '../modules/meeting-notes/runs/staged/stagedRunner.js';
import {
  extractRawQuotes,
  transcriptQuoteHitRate,
  oneshotLoss,
  stagedCoverage,
  renderEvalReport,
  fillRate,
  stagedCallBreakdown,
  type EvalRow,
  type StagedEval,
  type OneshotEval,
} from '../modules/meeting-notes/runs/staged/evalReport.js';

const MAX_MEETINGS = 5;
/** oneshot 落库走 persistClaudeAxes：新版打 'API Oneshot'，早期版本打 'claude_cli'（与 claude-cli 模式共用） */
const ONESHOT_SOURCES = ['API Oneshot', 'claude_cli'];
const NODE_TABLES: Array<[string, string]> = [
  ['mn_decisions', 'meeting_id'],
  ['mn_commitments', 'meeting_id'],
  ['mn_assumptions', 'meeting_id'],
  ['mn_open_questions', 'first_raised_meeting_id'],
];

function args(): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  const a = process.argv.slice(2);
  for (let i = 0; i < a.length; i++) {
    if (!a[i].startsWith('--')) continue;
    const key = a[i].slice(2);
    const v = a[i + 1];
    if (v && !v.startsWith('--')) { out[key] = v; i++; } else out[key] = true;
  }
  return out;
}

interface Candidate { meetingId: string; runId: string; title: string; chars: number; hasRaw: boolean }

async function listCandidates(): Promise<Candidate[]> {
  const r = await query(
    `SELECT DISTINCT ON (r.scope_id) r.scope_id::text AS meeting_id, r.id::text AS run_id,
            a.title, length(a.content) AS chars, (r.metadata ? 'oneshotRaw') AS has_raw
       FROM mn_runs r JOIN assets a ON a.id = r.scope_id::text
      WHERE r.scope_kind = 'meeting' AND r.metadata->>'mode' = 'api-oneshot' AND r.state = 'succeeded'
        AND a.content IS NOT NULL
      ORDER BY r.scope_id, r.finished_at DESC NULLS LAST`,
  );
  return r.rows
    .map((x: any) => ({ meetingId: x.meeting_id, runId: x.run_id, title: String(x.title ?? ''), chars: Number(x.chars), hasRaw: !!x.has_raw }))
    .sort((a: Candidate, b: Candidate) => b.chars - a.chars);
}

/** 自动选：最长的 1 场（不论有无 raw）+ 有 oneshotRaw 的里按字数取剩余 */
function pickDefault(c: Candidate[]): Candidate[] {
  const out: Candidate[] = [];
  if (c[0]) out.push(c[0]);
  for (const x of c) {
    if (out.length >= MAX_MEETINGS) break;
    if (x.hasRaw && !out.includes(x)) out.push(x);
  }
  return out.slice(0, MAX_MEETINGS);
}

async function oneshotEval(meetingId: string, content: string): Promise<OneshotEval | null> {
  const r = await query(
    `SELECT id::text AS id, metadata, cost_ms FROM mn_runs
      WHERE scope_kind = 'meeting' AND scope_id::text = $1 AND metadata->>'mode' = 'api-oneshot' AND state = 'succeeded'
      ORDER BY finished_at DESC NULLS LAST LIMIT 1`,
    [meetingId],
  );
  const run = r.rows[0];
  if (!run) return null;
  const m = run.metadata ?? {};
  let nodes = 0;
  for (const [t, col] of NODE_TABLES) {
    const q = await query(
      `SELECT count(*)::int AS n FROM ${t} WHERE ${col}::text = $1 AND source = ANY($2::text[]) AND COALESCE(node_status, 'active') = 'active'`,
      [meetingId, ONESHOT_SOURCES],
    );
    nodes += q.rows[0]?.n ?? 0;
  }
  const rel = await query(
    `SELECT
       (SELECT count(*) FROM mn_decisions WHERE meeting_id::text = $1 AND source = ANY($2::text[]) AND cardinality(COALESCE(based_on_ids, '{}')) > 0)
     + (SELECT count(*) FROM mn_assumptions WHERE meeting_id::text = $1 AND source = ANY($2::text[]) AND cardinality(COALESCE(underpins_decision_ids, '{}')) > 0) AS n`,
    [meetingId, ONESHOT_SOURCES],
  );
  const raw = typeof m.oneshotRaw === 'string' ? m.oneshotRaw : null;
  const maxTokens = Number(process.env.MN_ONESHOT_MAX_TOKENS ?? 16384);
  return {
    runId: run.id,
    calls: Number(m.llmCalls ?? 1),
    inputTokens: Number(m.inputTokens ?? 0),
    outputTokens: Number(m.outputTokens ?? 0),
    ms: Number(run.cost_ms ?? 0),
    nodes,
    relations: Number(rel.rows[0]?.n ?? 0),
    quoteHitRateTranscript: raw ? transcriptQuoteHitRate(extractRawQuotes(raw), content) : null,
    loss: oneshotLoss({
      contentChars: content.length,
      outputTokens: Number(m.outputTokens ?? 0),
      rawTruncated: m.oneshotRawTruncated == null ? null : m.oneshotRawTruncated === true || m.oneshotRawTruncated === 'true',
      maxTokens,
    }),
  };
}

interface StagedEvalOpts { full: boolean; wikiRoot: string | null; q: (sql: string, p?: any[]) => Promise<{ rows: any[] }> }

async function stagedEval(deps: ReturnType<typeof createPipelineDeps>, meetingId: string, content: string, workspaceId: string | null, opts: StagedEvalOpts = { full: false, wikiRoot: null, q: query as any }): Promise<StagedEval> {
  const query = opts.q;
  const ins = await query(
    `INSERT INTO mn_runs (scope_kind, scope_id, axis, sub_dims, preset, state, triggered_by, metadata, workspace_id, started_at)
     VALUES ('meeting', $1::uuid, 'all', '{}', 'standard', 'running', 'manual', $2::jsonb, $3, NOW())
     RETURNING id::text AS id`,
    [meetingId, JSON.stringify({ mode: 'staged', eval: opts.full ? 'G4.5' : 'G1.6' }), workspaceId],
  );
  const runId = ins.rows[0].id as string;
  const counter: LLMUsageCounter = { input: 0, output: 0, calls: 0 };
  const t0 = Date.now();
  try {
    const out = await llmUsageStorage.run(counter, () =>
      runStagedMode(deps, {
        runId,
        meetingId,
        writeStep: async (_s, _r, label) => { console.log(`  [${meetingId.slice(0, 8)}] ${label}`); },
        wikiRoot: opts.wikiRoot,
      }),
    );
    // 脚本里没有 eventBus：L3 传播同步执行，计入耗时
    let propagation: unknown = null;
    if (opts.full) {
      try {
        const p = await propagateRelationChange(deps.db, { workspaceId, meetingIds: [meetingId], cause: 'eval.G4.5' });
        propagation = { relations: p.relations, dirtyScopes: p.dirtyScopes.length, needsReview: p.needsReview };
      } catch (e) {
        propagation = { error: (e as Error).message };
      }
      console.log(`  [${meetingId.slice(0, 8)}] L3 传播：${JSON.stringify(propagation)}`);
    }
    const ms = Date.now() - t0;
    await query(
      `UPDATE mn_runs SET state = 'succeeded', finished_at = NOW(), cost_ms = $2, cost_tokens = $3,
              metadata = metadata || jsonb_build_object('inputTokens', $4::int, 'outputTokens', $5::int, 'llmCalls', $6::int,
                                                        'cacheReadTokens', $7::int, 'cacheWriteTokens', $8::int)
        WHERE id = $1`,
      [runId, ms, counter.input + counter.output, counter.input, counter.output, counter.calls, counter.cacheRead ?? 0, counter.cacheWrite ?? 0],
    );
    console.log(`  [${meetingId.slice(0, 8)}] tokens in=${counter.input} (cache read=${counter.cacheRead ?? 0}, write=${counter.cacheWrite ?? 0}) out=${counter.output} calls=${counter.calls}`);
    // Stage 1 原始引文（修复前）按全文校验，与 oneshot 同口径
    const sk = out.stage1.skeleton as any;
    const quotes: string[] = [];
    for (const k of ['decisions', 'commitments', 'assumptions', 'openQuestions', 'risks', 'claims', 'relations']) {
      for (const n of sk[k] ?? []) if (n.quote) quotes.push(String(n.quote));
    }
    const rep = out.stage4.report;
    const s4 = out.stage4.skeleton as any;
    const nodes = ['decisions', 'commitments', 'assumptions', 'openQuestions', 'risks', 'claims'].reduce((s, k) => s + (s4[k]?.length ?? 0), 0);
    return {
      ok: true,
      error: null,
      segments: out.stage0.stats.segmentCount,
      coveragePct: stagedCoverage(out.stage0.stats.turnCount, out.stage0.segments),
      failedSegments: out.stage1.stats.failedSegments,
      calls: counter.calls,
      inputTokens: counter.input,
      outputTokens: counter.output,
      cacheReadTokens: counter.cacheRead ?? 0,
      ms,
      nodes,
      relations: s4.relations?.length ?? 0,
      quoteHitRateAnchored: rep.quotes.hitRate,
      quoteHitRateTranscript: transcriptQuoteHitRate(quotes, content),
      relationFillRate: rep.relations.fillRate,
      dropped: rep.dropped,
      retryCalls: rep.retry.calls,
      full: opts.full ? await fullMetrics(query, meetingId, out) : undefined,
    };
  } catch (e) {
    const msg = (e as Error).message;
    await query(`UPDATE mn_runs SET state = 'failed', finished_at = NOW(), error_message = $2 WHERE id = $1`, [runId, msg.slice(0, 500)]);
    return {
      ok: false, error: msg.slice(0, 120), segments: 0, coveragePct: 0, failedSegments: 0, calls: counter.calls,
      inputTokens: counter.input, outputTokens: counter.output, ms: Date.now() - t0, nodes: 0, relations: 0,
      quoteHitRateAnchored: null, quoteHitRateTranscript: { checked: 0, matched: 0, rate: null }, relationFillRate: null,
      dropped: { nodes: 0, fields: 0, relations: 0 }, retryCalls: 0,
    };
  }
}

async function fullMetrics(q: StagedEvalOpts['q'], meetingId: string, out: any): Promise<NonNullable<StagedEval['full']>> {
  const edges = await q(
    `SELECT src_id::text AS src, dst_id::text AS dst, split_part(prompt_version, '@', 1) AS stage
       FROM mn_relations
      WHERE meeting_id = $1::uuid AND status IN ('active', 'proposed')
        AND (prompt_version LIKE 'stage2@%' OR prompt_version LIKE 'stage3@%')`,
    [meetingId],
  );
  const ends = { stage2: new Set<string>(), stage3: new Set<string>() } as Record<string, Set<string>>;
  for (const e of edges.rows) { ends[e.stage]?.add(e.src); ends[e.stage]?.add(e.dst); }
  const ids = Object.values(out.persisted?.ids ?? {}) as Array<{ type: string; id: string }>;
  const s2 = out.stage2;
  const s3 = out.stage3;
  const s5 = out.stage5;
  return {
    callsByStage: stagedCallBreakdown({
      stage1: out.stage1?.stats ?? null,
      stage4: { retryCalls: out.stage4?.report?.retry?.calls ?? 0 },
      stage2: s2?.stats ?? null,
      stage3: s3?.stats ?? null,
      stage5: s5?.stats ?? null,
    }),
    l2: {
      candidates: s2?.stats?.candidates ?? 0, edges: s2?.stats?.edges ?? 0, proposed: s2?.stats?.proposed ?? 0,
      fillRate: fillRate(ids.map((x) => x.id), ends.stage2),
      skipped: s2?.skipped ?? null,
      error: s2 ? (s2.errors?.[0] ?? null) : 'Stage 2 出错或关闭',
    },
    stage3: {
      groups: s3?.stats?.groups ?? 0, failedGroups: s3?.stats?.failedGroups ?? 0, relations: s3?.stats?.relations ?? 0,
      fillRate: fillRate(ids.filter((x) => x.type === 'mn.decision').map((x) => x.id), ends.stage3),
      error: s3 ? null : 'Stage 3 出错或关闭',
    },
    stage5: { analysis: s5?.stats?.analysis ?? null, narrative: s5?.stats?.narrative ?? null, error: s5 ? (s5.errors?.[0] ?? null) : 'Stage 5 出错或关闭' },
  };
}

/** --full：每场会议一个事务（默认 ROLLBACK），deps.db 绑定到这个连接 */
async function inTransaction<T>(keep: boolean, fn: (q: StagedEvalOpts['q']) => Promise<T>): Promise<T> {
  const client: pg.PoolClient = await getClient();
  try {
    await client.query('BEGIN');
    const out = await fn((sql, p) => client.query(sql, p) as any);
    await client.query(keep ? 'COMMIT' : 'ROLLBACK');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

async function main(): Promise<void> {
  const a = args();
  const all = await listCandidates();
  if (a.list) {
    for (const c of all) console.log(`${c.meetingId}  ${String(c.chars).padStart(6)}  raw=${c.hasRaw ? 'Y' : 'N'}  ${c.title}`);
    console.log('默认会选：', pickDefault(all).map((c) => c.meetingId.slice(0, 8)).join(', '));
    return;
  }
  let picked: Candidate[];
  if (typeof a.meetings === 'string') {
    const ids = a.meetings.split(',').map((s) => s.trim()).filter(Boolean);
    if (ids.length > MAX_MEETINGS) throw new Error(`最多 ${MAX_MEETINGS} 场（成本上限）`);
    picked = ids.map((id) => all.find((c) => c.meetingId === id) ?? { meetingId: id, runId: '', title: '', chars: 0, hasRaw: false });
  } else {
    picked = pickDefault(all);
  }
  if (picked.length === 0) throw new Error('没有可评估的会议');

  if (!a['fake-llm']) initLLMRouter();
  const deps = createPipelineDeps({
    db: createPipelineDBAdapter(query),
    experts: { invoke: async () => ({ success: false, error: 'eval-stub' }) } as any,
    expertApplication: { resolveForMeetingKind: () => null, shouldSkipExpertAnalysis: () => false } as any,
  });

  // --fake-llm：只验证管线 / SQL（不调用真实 LLM，报告写到 --out 或临时文件）
  if (a['fake-llm']) {
    (deps as any).llm = {
      complete: async () => '{}',
      completeWithSystem: async () => {
        const c = llmUsageStorage.getStore();
        if (c) c.calls++;
        return '{}';
      },
    };
  }
  const rows: EvalRow[] = [];
  let totalCalls = 0;
  for (const c of picked) {
    const r = await query(`SELECT title, content, workspace_id::text AS ws FROM assets WHERE id = $1`, [c.meetingId]);
    const asset = r.rows[0];
    if (!asset?.content) { console.warn(`跳过 ${c.meetingId}：没有内容`); continue; }
    const content = String(asset.content);
    console.log(`▶ ${c.meetingId.slice(0, 8)} ${asset.title}（${content.length} 字）`);
    let staged: StagedEval;
    if (a.full) {
      const wikiRoot = mkdtempSync(join(tmpdir(), 'staged-eval-wiki-'));
      try {
        let sqlErrors = 0;
        staged = await inTransaction(!!a.keep, async (q0) => {
          const q: StagedEvalOpts['q'] = async (sql, p) => {
            try { return await q0(sql, p); } catch (e) { sqlErrors++; console.warn('  SQL 错误：', (e as Error).message.slice(0, 160)); throw e; }
          };
          const d = { ...deps, db: createPipelineDBAdapter(q as any), eventBus: undefined } as any;
          let r = await stagedEval(d, c.meetingId, content, asset.ws ?? null, { full: true, wikiRoot, q });
          if (!r.ok && /429|rate|timeout|ECONN|socket/i.test(r.error ?? '')) {
            console.warn(`  重试一次（${r.error}）`);
            await new Promise((res) => setTimeout(res, 20_000));
            r = await stagedEval(d, c.meetingId, content, asset.ws ?? null, { full: true, wikiRoot, q });
          }
          return r;
        });
        if (sqlErrors > 0) console.warn(`  本场事务内 SQL 错误 ${sqlErrors} 条`);
      } finally {
        rmSync(wikiRoot, { recursive: true, force: true });
      }
      totalCalls += staged.calls;
    } else {
      staged = await stagedEval(deps, c.meetingId, content, asset.ws ?? null);
    }
    const oneshot = await oneshotEval(c.meetingId, content);
    console.log(`  staged: ok=${staged.ok} calls=${staged.calls} nodes=${staged.nodes} rel=${staged.relations} ${staged.error ?? ''}`);
    rows.push({ meetingId: c.meetingId, title: String(asset.title ?? ''), chars: content.length, staged, oneshot });
    // 每场结束就落一份中间结果（进程中途被杀时不丢已完成的场次）
    if (a.full) {
      try { writeFileSync(resolve(process.cwd(), 'docs/.staged-eval-final.partial.json'), JSON.stringify({ totalCalls, rows }, null, 2)); } catch { /* ignore */ }
    }
  }

  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const md = renderEvalReport(rows, {
    date,
    model: process.env.MN_STAGED_MODEL || process.env.ANTHROPIC_MODEL || '(router 默认)',
    full: !!a.full,
    notes: a.full ? [`本次真实 LLM 调用合计 ${totalCalls} 次（含重试）；每场会议在单独事务中执行${a.keep ? '并提交' : '后 ROLLBACK，本地库无残留'}；wiki 写入临时目录后删除。`] : [],
  });
  const outPath = typeof a.out === 'string'
    ? resolve(a.out)
    : resolve(process.cwd(), a.full ? `docs/staged-eval-final-${date}.md` : `docs/staged-eval-${date}.md`);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, md);
  writeFileSync(outPath.replace(/\.md$/, '.json'), JSON.stringify(rows, null, 2));
  console.log(`报告：${outPath}`);
}

main()
  .catch((e) => {
    console.error('[eval-staged] fatal:', (e as Error).message);
    process.exitCode = 1;
  })
  .finally(() => closePool().catch(() => {}));
