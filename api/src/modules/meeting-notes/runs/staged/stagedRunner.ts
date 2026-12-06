// runs/staged/stagedRunner.ts — staged 模式编排（ADR-005 §6）
//
// Stage 0  准备上下文 ─── 纯代码（stage0.ts）
// Stage 1  骨架抽取 ───── LLM（stage1.ts）
// Stage 1.5 身份解析 ──── 纯代码 + 落库（stage15.ts）
// Stage 2 / 3 / 4 / 5 ─── 后续 goal
//
// 每个 stage 的统计合并写入 mn_runs.metadata.staged.<stage>，前端 / 评估脚本据此对比。

import type { MeetingNotesDeps } from '../../types.js';
import { PersonRoster } from '../personRoster.js';
import { buildStage0, type Stage0Result } from './stage0.js';
import { runStage1, type Stage1Result } from './stage1.js';
import { resolveIdentities, persistStagedSkeleton, type PersistResult } from './stage15.js';

export type StagedStepKey = 'ingest' | 'segment' | 'dispatch' | 'dec' | 'axes' | 'synth' | 'render';

export interface StagedContext {
  runId: string;
  meetingId: string;
  writeStep: (step: StagedStepKey, ratio: number, label: string) => Promise<void>;
}

export interface StagedRunResult {
  stage0: Stage0Result;
  stage1: Stage1Result;
  persisted: PersistResult;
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

  // ── Stage 1.5 身份解析 + 落库 ────────────────────────────
  await ctx.writeStep('dec', 0.1, 'staged · Stage 1.5 身份解析 + 落库');
  const resolved = resolveIdentities(stage1.skeleton, { stage0, roster });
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
    stage15: { ...resolved.stats, unresolvedPeople: resolved.unresolvedPeople.slice(0, 30), ...persisted },
  });
  await ctx.writeStep(
    'dec',
    1.0,
    `staged · Stage 1.5 完成：人物 ${resolved.stats.peopleResolved} 已解析 / ${resolved.stats.peopleUnresolved} 待复核，` +
      `关系 ${persisted.relations.written} 条`,
  );

  return { stage0, stage1, persisted };
}
