// runs/staged/stagedRunner.ts — staged 模式编排（ADR-005 §6）
//
// Stage 0  准备上下文 ─── 纯代码（stage0.ts）
// Stage 1  骨架抽取 ───── LLM（stage1.ts）
// Stage 4  校验 ───────── 纯代码 + 至多 1 次修复调用（stage4.ts）；Phase 1 先放在 1 → 1.5 之间，保证落库节点有有效证据
// Stage 1.5 身份解析 ──── 纯代码 + 落库（stage15.ts）
// Stage 2  跨会议对齐 ─── 代码召回（stage2Recall.ts）+ LLM 判定，只写 L2 边（stage2.ts）；
//                         MN_STAGED_STAGE2=0 关闭；出错只记 metadata，不让 run 失败
// Stage 3 / 5 ─────────── 后续 goal
//
// 每个 stage 的统计合并写入 mn_runs.metadata.staged.<stage>，前端 / 评估脚本据此对比。

import type { MeetingNotesDeps } from '../../types.js';
import { PersonRoster } from '../personRoster.js';
import { buildStage0, type Stage0Result } from './stage0.js';
import { runStage1, type Stage1Result } from './stage1.js';
import { resolveIdentities, persistStagedSkeleton, type PersistResult } from './stage15.js';
import { runStage4, type Stage4Result, type QualityReport } from './stage4.js';
import { recallCandidates } from './stage2Recall.js';
import { runStage2, type Stage2Result } from './stage2.js';

export type StagedStepKey = 'ingest' | 'segment' | 'dispatch' | 'dec' | 'axes' | 'synth' | 'render';

export interface StagedContext {
  runId: string;
  meetingId: string;
  writeStep: (step: StagedStepKey, ratio: number, label: string) => Promise<void>;
}

export interface StagedRunResult {
  stage0: Stage0Result;
  stage1: Stage1Result;
  stage4: Stage4Result;
  persisted: PersistResult;
  /** Stage 2 结果；关闭或出错时为 null */
  stage2: Stage2Result | null;
}

/** 主体注册表只收这些类型（人物走花名册，概念/指标/事件噪声太大） */
export const ENTITY_REGISTRY_TYPES = ['company', 'organization', 'product', 'project', 'technology', 'brand'];

export async function mergeStagedMetadata(
  deps: MeetingNotesDeps,
  runId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  try {
    await deps.db.query(
      `UPDATE mn_runs
          SET metadata = jsonb_set(
                COALESCE(metadata, '{}'::jsonb),
                '{staged}',
                COALESCE(metadata->'staged', '{}'::jsonb) || $2::jsonb
              )
        WHERE id = $1`,
      [runId, JSON.stringify(patch)],
    );
  } catch (e) {
    console.warn('[stagedRunner] metadata.staged 写入失败:', (e as Error).message);
  }
}

/** 质量报告写到 mn_runs.metadata.qualityReport（顶层，评估脚本 / 前端直接读） */
export async function writeQualityReport(deps: MeetingNotesDeps, runId: string, report: QualityReport): Promise<void> {
  try {
    await deps.db.query(
      `UPDATE mn_runs
          SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('qualityReport', $2::jsonb)
        WHERE id = $1`,
      [runId, JSON.stringify(report)],
    );
  } catch (e) {
    console.warn('[stagedRunner] metadata.qualityReport 写入失败:', (e as Error).message);
  }
}

async function loadEntityCandidates(
  deps: MeetingNotesDeps,
  content: string,
): Promise<Array<{ id: string; name: string; type: string | null; aliases: string[] }>> {
  try {
    const r = await deps.db.query(
      `SELECT id, canonical_name, entity_type, aliases
         FROM content_entities
        WHERE entity_type = ANY($2::text[])
          AND length(canonical_name) >= 2
          AND (position(canonical_name in $1) > 0
               OR EXISTS (SELECT 1 FROM unnest(COALESCE(aliases, '{}'::text[])) a
                           WHERE length(a) >= 2 AND position(a in $1) > 0))
        LIMIT 300`,
      [content, ENTITY_REGISTRY_TYPES],
    );
    return r.rows.map((row: any) => ({
      id: String(row.id),
      name: String(row.canonical_name),
      type: row.entity_type ?? null,
      aliases: Array.isArray(row.aliases) ? row.aliases.map(String) : [],
    }));
  } catch (e) {
    console.warn('[stagedRunner] 主体候选加载失败，注册表为空:', (e as Error).message);
    return [];
  }
}

export async function runStagedMode(deps: MeetingNotesDeps, ctx: StagedContext): Promise<StagedRunResult> {
  // ── Stage 0 ──────────────────────────────────────────────
  await ctx.writeStep('ingest', 0.1, 'staged · Stage 0 准备上下文');
  const a = await deps.db.query(
    `SELECT id, title, content, metadata, workspace_id
       FROM assets
      WHERE id = $1 AND content IS NOT NULL AND length(content) > 0`,
    [ctx.meetingId],
  );
  const asset = a.rows[0];
  if (!asset) throw new Error(`staged: 会议 ${ctx.meetingId} not found 或无内容`);

  // staged 模式始终使用花名册（只做匹配，不造人；未解析的人名在 Stage 1.5 进复核队列）
  let roster: PersonRoster | null = null;
  try {
    roster = await PersonRoster.build(deps, ctx.meetingId);
  } catch (e) {
    console.warn('[stagedRunner] PersonRoster.build 失败，Stage 0 无花名册:', (e as Error).message);
  }
  const entities = await loadEntityCandidates(deps, String(asset.content));

  const stage0 = buildStage0({
    content: String(asset.content),
    people: roster?.listMembers() ?? [],
    attendeeIds: roster?.attendees() ?? [],
    entities,
    matchSpeaker: roster ? (label) => {
      const m = roster!.match(label);
      return { personId: m.personId, tier: m.tier };
    } : undefined,
  });

  await mergeStagedMetadata(deps, ctx.runId, {
    stage0: {
      ...stage0.stats,
      people: stage0.people.length,
      entities: stage0.entities.length,
      speakers: stage0.speakers.map((s) => ({
        key: s.key, label: s.label, personId: s.personId, ref: s.personRef,
        tier: s.matchTier, pct: s.speakingPct, durationSec: s.durationSec,
      })),
    },
  });
  await ctx.writeStep(
    'segment',
    1.0,
    `staged · Stage 0 完成：${stage0.stats.turnCount} 条发言 / ${stage0.stats.segmentCount} 段 / ` +
      `${stage0.people.length} 人 / ${stage0.entities.length} 个主体`,
  );

  // ── Stage 1 骨架抽取 ─────────────────────────────────────
  await ctx.writeStep('dispatch', 0.1, `staged · Stage 1 骨架抽取（${stage0.segments.length} 段）`);
  const stage1 = await runStage1(deps, { title: String(asset.title ?? ''), stage0 });
  if (stage1.stats.segments > 0 && stage1.stats.failedSegments === stage1.stats.segments) {
    await mergeStagedMetadata(deps, ctx.runId, { stage1: { ...stage1.stats, errors: stage1.errors.slice(0, 10) } });
    throw new Error(`staged: Stage 1 全部 ${stage1.stats.segments} 段失败：${stage1.errors[0] ?? ''}`);
  }
  await ctx.writeStep('dispatch', 1.0, `staged · Stage 1 完成：${stage1.stats.nodes} 个节点 / ${stage1.stats.relations} 条关系`);

  // ── Stage 4 校验（落库前）────────────────────────────────
  await ctx.writeStep('dec', 0.05, 'staged · Stage 4 校验骨架证据');
  const stage4 = await runStage4(deps, {
    skeleton: stage1.skeleton,
    stage0,
    retry: process.env.MN_STAGED_STAGE4_RETRY !== '0',
  });
  await writeQualityReport(deps, ctx.runId, stage4.report);
  await mergeStagedMetadata(deps, ctx.runId, {
    stage4: {
      quoteHitRate: stage4.report.quotes.hitRate,
      relationFillRate: stage4.report.relations.fillRate,
      droppedNodes: stage4.report.dropped.nodes,
      droppedFields: stage4.report.dropped.fields,
      droppedRelations: stage4.report.dropped.relations,
      retryCalls: stage4.report.retry.calls,
    },
  });
  const q = stage4.report.quotes;
  await ctx.writeStep(
    'dec',
    0.1,
    `staged · Stage 4 完成：引文命中 ${q.matched}/${q.checked}，丢弃节点 ${stage4.report.dropped.nodes} / ` +
      `字段 ${stage4.report.dropped.fields} / 关系 ${stage4.report.dropped.relations}`,
  );

  // ── Stage 1.5 身份解析 + 落库 ────────────────────────────
  await ctx.writeStep('dec', 0.15, 'staged · Stage 1.5 身份解析 + 落库');
  const resolved = resolveIdentities(stage4.skeleton, { stage0, roster });
  const persisted = await persistStagedSkeleton(deps, {
    meetingId: ctx.meetingId,
    workspaceId: asset.workspace_id ? String(asset.workspace_id) : null,
    runId: ctx.runId,
    promptVersion: stage1.promptVersion,
    resolved,
    roster,
  });
  await mergeStagedMetadata(deps, ctx.runId, {
    stage1: {
      promptVersion: stage1.promptVersion,
      ...stage1.stats,
      issues: stage1.issues.slice(0, 20),
      errors: stage1.errors.slice(0, 10),
    },
    stage15: {
      ...resolved.stats,
      unresolvedPeople: resolved.unresolvedPeople.slice(0, 30),
      nodes: persisted.nodes,
      retracted: persisted.retracted,
      relations: persisted.relations,
      unresolved: persisted.unresolved,
    },
  });
  await ctx.writeStep(
    'dec',
    1.0,
    `staged · Stage 1.5 完成：人物 ${resolved.stats.peopleResolved} 已解析 / ${resolved.stats.peopleUnresolved} 待复核，` +
      `关系 ${persisted.relations.written} 条`,
  );

  // ── Stage 2 跨会议对齐（只写 L2 边）──────────────────────
  let stage2: Stage2Result | null = null;
  if (process.env.MN_STAGED_STAGE2 !== '0') {
    await ctx.writeStep('synth', 0.1, 'staged · Stage 2 召回历史候选');
    let recallStats: unknown = null;
    try {
      const recall = await recallCandidates(deps, { meetingId: ctx.meetingId, resolved, stage0 });
      recallStats = { skipped: recall.skipped, pool: recall.stats.pool, selected: recall.stats.selected, errors: recall.stats.errors.slice(0, 10) };
      stage2 = await runStage2(deps, {
        meetingId: ctx.meetingId,
        stage0,
        resolved,
        persistedIds: persisted.ids,
        recall,
        runId: ctx.runId,
        title: String(asset.title ?? ''),
      });
      await mergeStagedMetadata(deps, ctx.runId, {
        stage2: {
          promptVersion: stage2.promptVersion,
          skipped: stage2.skipped,
          ...stage2.stats,
          written: stage2.written,
          issues: stage2.issues.slice(0, 20),
          errors: stage2.errors.slice(0, 10),
          recall: recallStats,
        },
      });
      await ctx.writeStep(
        'synth',
        1.0,
        stage2.skipped
          ? `staged · Stage 2 跳过：${stage2.skipped}`
          : `staged · Stage 2 完成：候选 ${stage2.stats.candidates} 条，关系 ${stage2.stats.edges} 条（待确认 ${stage2.stats.proposed}）`,
      );
    } catch (e) {
      console.warn('[stagedRunner] Stage 2 失败（不影响本次 run）:', (e as Error).message);
      await mergeStagedMetadata(deps, ctx.runId, { stage2: { error: (e as Error).message, recall: recallStats } });
      stage2 = null;
    }
  }

  return { stage0, stage1, stage4, persisted, stage2 };
}
