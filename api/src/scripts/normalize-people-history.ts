/**
 * normalize-people-history.ts — 花名册历史数据一次性归一
 *
 *   0. 备份：mn_people → mn_people_backup_<stamp>（仅 --apply，已存在则跳过）
 *   1. 名字/别名清洗（仅 person / 未分类 / unclear 且是单人名的行）
 *        canonical：NFKC、去零宽、CJK 内空格、首尾标点；原名记入 metadata.previous_names
 *        aliases  ：去测试残留 / 说话人占位；「赵一萌/说话人2」→「赵一萌」；「@Damon」→「Damon」；按匹配键去重
 *   2. 未分类行打标：说话人占位 → placeholder；多人复合 → unclear + compound_parts
 *   3. 高置信重复自动合并（同工作区、同名/别名/全名+称谓、且不同场共同发言）—— 走 mn_merge_people_logged，可逐条撤销
 *   4. 其余疑似重复写入 mn_people_merge_candidates 等人工复核（--llm 时附 LLM 裁决建议）
 *
 * 默认 dry-run；--apply 写库。可重复执行（幂等）。
 *   npx tsx src/scripts/normalize-people-history.ts [--apply] [--llm] [--workspace <uuid>]
 */
import 'dotenv/config';
import { query } from '../db/connection.js';
import { initLLMRouter } from '../providers/index.js';
import { createPipelineDBAdapter, createPipelineDeps, createSemanticEmbeddingAdapter } from '../modules/meeting-notes/adapters/pipeline.js';
import { normalizeName, matchKey, cleanAlias, isJunkAlias, parseNameExpression } from '../modules/meeting-notes/parse/nameNormalize.js';
import { findDuplicatePairs } from '../modules/meeting-notes/review/peopleDedupe.js';
import {
  loadDedupePeople, loadNotSame, mergePeopleLogged, scanPeopleDuplicates, adjudicateCandidatesWithLLM,
} from '../modules/meeting-notes/review/peopleMergeService.js';

const STAMP = '20261206';
const TAG = `history-normalize-${STAMP}`;
const argv = process.argv;
const apply = argv.includes('--apply');
const useLlm = argv.includes('--llm');
const wsArg = (() => { const i = argv.indexOf('--workspace'); return i > 0 ? argv[i + 1] : null; })();
const NAME_KINDS = new Set<string | null>([null, 'person', 'unclear']);

(async () => {
  const db = createPipelineDBAdapter(query);
  console.log(`模式：${apply ? 'APPLY（写库）' : 'DRY-RUN'}${wsArg ? `  工作区=${wsArg}` : ''}\n`);

  if (apply) {
    const exists = (await query(`SELECT to_regclass('public.mn_people_backup_${STAMP}') IS NOT NULL AS ok`)).rows[0].ok;
    if (!exists) {
      await query(`CREATE TABLE mn_people_backup_${STAMP} AS SELECT * FROM mn_people`);
      console.log(`0. 已备份 mn_people → mn_people_backup_${STAMP}`);
    } else console.log(`0. 备份表 mn_people_backup_${STAMP} 已存在，跳过`);
  }

  // ---------- 1 + 2 ----------
  const rows = (await query(
    `SELECT id::text, canonical_name, aliases, org, metadata, metadata->>'person_kind' AS kind, workspace_id::text
       FROM mn_people WHERE ($1::uuid IS NULL OR workspace_id = $1::uuid)`,
    [wsArg],
  )).rows as any[];
  let renamed = 0, renameConflicts = 0, aliasRowsChanged = 0, aliasesDropped = 0, aliasesRewritten = 0, classified = 0;
  const samples: string[] = [];

  for (const r of rows) {
    const expr = parseNameExpression(r.canonical_name);
    const nameRow = NAME_KINDS.has(r.kind ?? null) && expr.kind === 'single';
    const oldAliases: string[] = Array.isArray(r.aliases) ? r.aliases : [];

    // 1a canonical
    let canonical = r.canonical_name as string;
    const norm = normalizeName(canonical);
    const renameTo = nameRow && norm && norm !== canonical ? norm : null;

    // 1b aliases
    const keep: string[] = [];
    const seen = new Set<string>([matchKey(renameTo ?? canonical)]);
    const dropped: string[] = [];
    let rewritten = 0;
    for (const a of oldAliases) {
      if (isJunkAlias(a)) { dropped.push(a); continue; }
      const c = cleanAlias(a);
      const v = c ?? normalizeName(a);
      if (!v) { dropped.push(a); continue; }
      if (c && c !== a) rewritten++;
      const k = matchKey(v);
      if (seen.has(k)) { if (v !== a || k === matchKey(renameTo ?? canonical)) dropped.push(a); continue; }
      seen.add(k);
      keep.push(v);
    }
    if (renameTo && matchKey(renameTo) !== matchKey(canonical) && !seen.has(matchKey(canonical))) keep.push(canonical);
    const aliasChanged = keep.length !== oldAliases.length || keep.some((a, i) => a !== oldAliases[i]);

    // 2 classification
    let newKind: string | null = null;
    const patch: Record<string, any> = {};
    if (r.kind == null) {
      if (expr.kind === 'placeholder') newKind = 'placeholder';
      else if (expr.kind === 'compound') { newKind = 'unclear'; patch.compound_parts = expr.names; }
    }

    if (!renameTo && !aliasChanged && !newKind) continue;
    if (renameTo) renamed++;
    if (aliasChanged) { aliasRowsChanged++; aliasesDropped += dropped.length; aliasesRewritten += rewritten; }
    if (newKind) classified++;
    if (samples.length < 25) {
      samples.push(`  ${r.canonical_name}${renameTo ? ` ⇒ ${renameTo}` : ''}${aliasChanged ? `  别名 ${JSON.stringify(oldAliases)} ⇒ ${JSON.stringify(keep)}` : ''}${newKind ? `  分类 → ${newKind}` : ''}`);
    }
    if (!apply) continue;

    const meta = {
      ...patch,
      ...(newKind ? { person_kind: newKind, classified_by: TAG } : {}),
      normalized_by: TAG,
      ...(renameTo ? { previous_names: [...(r.metadata?.previous_names ?? []), canonical] } : {}),
      ...(dropped.length ? { removed_aliases: [...(r.metadata?.removed_aliases ?? []), ...dropped] } : {}),
    };
    try {
      await query(
        `UPDATE mn_people SET canonical_name = $2, aliases = $3::text[], metadata = COALESCE(metadata, '{}'::jsonb) || $4::jsonb, updated_at = NOW() WHERE id = $1`,
        [r.id, renameTo ?? canonical, keep, JSON.stringify(meta)],
      );
    } catch (e: any) {
      if (e?.code !== '23505') throw e;
      // (canonical_name, org) 唯一冲突：不改名（留给第 3 步按同名合并），只改别名/分类
      renameConflicts++;
      renamed--;
      const { previous_names, ...rest } = meta as any;
      await query(
        `UPDATE mn_people SET aliases = $2::text[], metadata = COALESCE(metadata, '{}'::jsonb) || $3::jsonb, updated_at = NOW() WHERE id = $1`,
        [r.id, keep.filter((a) => a !== canonical), JSON.stringify(rest)],
      );
    }
  }
  console.log(`1. 名字归一：改名 ${renamed}（唯一冲突跳过 ${renameConflicts}）；别名变更 ${aliasRowsChanged} 行，删除 ${aliasesDropped}，改写 ${aliasesRewritten}`);
  console.log(`2. 未分类打标：${classified} 行`);
  for (const s of samples) console.log(s);

  // ---------- 3 ----------
  const people = await loadDedupePeople(db, wsArg);
  const pairs = findDuplicatePairs(people, { notSame: await loadNotSame(db) });
  const auto = pairs.filter((p) => p.auto);
  console.log(`\n3. 高置信重复：${auto.length} 对（候选 ${pairs.length - auto.length} 对）`);
  const into = new Map<string, string>();
  const root = (id: string): string => { let x = id; while (into.has(x)) x = into.get(x)!; return x; };
  const nameOf = new Map(people.map((p) => [p.id, p.canonicalName]));
  let merged = 0, ceConflicts = 0;
  for (const p of auto) {
    const t = root(p.target), s = root(p.source);
    if (t === s) continue;
    console.log(`  [${p.tier}${p.evidence.via ? '/' + p.evidence.via : ''}] ${nameOf.get(s)} → ${nameOf.get(t)}`);
    if (apply) {
      const ce = (await query(`SELECT count(DISTINCT content_entity_id)::int n FROM mn_people WHERE id = ANY($1::uuid[]) AND content_entity_id IS NOT NULL`, [[t, s]])).rows[0].n;
      if (ce > 1) ceConflicts++;
      await mergePeopleLogged(db, t, s, TAG, `${p.tier}/${p.evidence.via ?? ''}: ${p.evidence.sourceName} → ${p.evidence.targetName}`);
    }
    into.set(s, t);
    merged++;
  }
  console.log(`  ${apply ? '已合并' : '将合并'} ${merged} 行${apply && ceConflicts ? `（其中 ${ceConflicts} 对双方各自桥接了不同 content_entity，已保留 target 的；实体层去重交给 content-library 合并流程）` : ''}`);

  // ---------- 4 ----------
  if (apply) {
    const after = await scanPeopleDuplicates(db, { workspaceId: wsArg });
    console.log(`\n4. 候选入队：${after.filter((p) => !p.auto).length} 对待人工复核（/meeting/review/people-dedupe）`);
    if (useLlm) {
      try { initLLMRouter(); } catch (e) { console.warn(`   LLM Router 初始化失败：${(e as Error).message}`); }
      const deps = createPipelineDeps({
        db, embedding: createSemanticEmbeddingAdapter(),
        experts: { invoke: async () => ({ success: false, error: 'stub' }) } as any,
        expertApplication: { resolveForMeetingKind: () => null, shouldSkipExpertAnalysis: () => false } as any,
      });
      const n = await adjudicateCandidatesWithLLM(deps, { limit: 200 });
      console.log(`   LLM 裁决：${n} 对`);
    }
  } else {
    const tiers = pairs.filter((p) => !p.auto).reduce((acc: Record<string, number>, p) => { acc[p.tier] = (acc[p.tier] ?? 0) + 1; return acc; }, {});
    console.log(`\n4. 将入队候选 ${pairs.length - auto.length} 对 ${JSON.stringify(tiers)}`);
    console.log('\n加 --apply 执行。');
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
