// CEO 棱镜 prompt 模块 · 统一入口
//
// 用法（runHandlers.ts）:
//   const def = PROMPTS[axis];
//   if (!def) return { ok:false, error:'unknown axis' };
//   const ctx = await loadPromptCtx(deps, run);
//   const result = await deps.llm.invoke({...});
//   const parsed = def.outputSchema.parse(JSON.parse(result.text));
//   for (const c of def.qualityChecks) {
//     const err = c(parsed, ctx);
//     if (err) throw new Error(`[${def.axis}] quality fail: ${err}`);
//   }

import type { PromptDef, PromptCtx } from './types.js';
import { compassStarsPrompt } from './compass-stars.js';
import { compassDriftAlertPrompt } from './compass-drift-alert.js';
import { compassEchoPrompt } from './compass-echo.js';
import { compassNarrativePrompt } from './compass-narrative.js';
import { boardroomRebuttalPrompt } from './boardroom-rebuttal.js';
import { boardroomAnnotationPrompt } from './boardroom-annotation.js';
import { boardroomConcernsPrompt } from './boardroom-concerns.js';
import { boardroomBriefTocPrompt } from './boardroom-brief-toc.js';
import { boardroomPromisesPrompt } from './boardroom-promises.js';
import { situationSignalPrompt } from './situation-signal.js';
import { situationRubricPrompt } from './situation-rubric.js';
import { balconyPromptPrompt } from './balcony-prompt.js';
import { warRoomSparkPrompt } from './war-room-spark.js';
import { warRoomFormationPrompt } from './war-room-formation.js';
import { ceoDecisionsCapturePrompt } from './ceo-decisions-capture.js';
import { loadL3Context } from './l3Context.js';
import { getCeoKnowledgeBrief } from '../../content-library/index.js';

export type { PromptDef, PromptCtx } from './types.js';

/** axis → prompt def 映射 */
export const PROMPTS: Record<string, PromptDef<any>> = {
  'compass-stars':         compassStarsPrompt,
  'compass-drift-alert':   compassDriftAlertPrompt,
  'compass-echo':          compassEchoPrompt,
  'compass-narrative':     compassNarrativePrompt,
  'boardroom-rebuttal':    boardroomRebuttalPrompt,
  'boardroom-annotation':  boardroomAnnotationPrompt,
  'boardroom-concerns':    boardroomConcernsPrompt,
  'boardroom-brief-toc':   boardroomBriefTocPrompt,
  'boardroom-promises':    boardroomPromisesPrompt,
  'situation-signal':      situationSignalPrompt,
  'situation-rubric':      situationRubricPrompt,
  'balcony-prompt':        balconyPromptPrompt,
  'war-room-spark':        warRoomSparkPrompt,
  'war-room-formation':    warRoomFormationPrompt,
  'ceo-decisions-capture': ceoDecisionsCapturePrompt,
};

export const PROMPT_AXES = Object.keys(PROMPTS);

// ─────────────────────────────────────────────────────────
// loadPromptCtx — 给一个 run 加载完整的 PromptCtx
//   db query 集中在这里，handler 只管"调 prompt → 写表"
// ─────────────────────────────────────────────────────────

interface LoadCtxArgs {
  scopeId: string | null;
  runId: string;
  /** mn_runs.workspace_id — 无 scope 时 L3 视图按 workspace 过滤（G4.3） */
  workspaceId?: string | null;
  /** 把 mn_runs.metadata 里的 axis-specific 字段透传给 prompt（如 expertId/briefId/weekStart）*/
  extra?: Record<string, unknown>;
}

interface DbHandle {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[] }>;
}

export async function loadPromptCtx(db: DbHandle, args: LoadCtxArgs): Promise<PromptCtx> {
  const { scopeId, runId, extra, workspaceId } = args;

  // scope name
  let scopeName: string | null = null;
  if (scopeId) {
    const r = await db.query(`SELECT name FROM mn_scopes WHERE id = $1::uuid AND ($2::uuid IS NULL OR workspace_id=$2::uuid)`, [scopeId, workspaceId ?? null]);
    scopeName = r.rows[0]?.name ?? null;
  }

  // meetings — 该 scope 绑定的会议（带 title）；无 scope 时按 workspace_id 严格隔离
  const meetingsRes = await db.query(
    scopeId
      ? `SELECT a.id::text AS id,
                COALESCE(NULLIF(trim(a.title), ''), NULLIF(trim(a.metadata->>'title'), ''), '未命名会议') AS title,
                a.created_at
           FROM mn_scope_members sm
           JOIN assets a ON a.id::text = sm.meeting_id::text AND a.workspace_id=sm.workspace_id
          WHERE sm.scope_id::text = $1::text AND ($2::uuid IS NULL OR sm.workspace_id=$2::uuid)
          ORDER BY sm.bound_at DESC NULLS LAST, a.created_at DESC NULLS LAST
          LIMIT 20`
      : `SELECT m.id::text AS id,
                COALESCE(NULLIF(trim(m.title), ''), '未命名会议') AS title,
                m.created_at
           FROM v_mn_meeting m
          WHERE ($1::uuid IS NULL OR m.workspace_id = $1::uuid)
          ORDER BY m.meeting_date DESC NULLS LAST
          LIMIT 20`,
    scopeId ? [scopeId, workspaceId ?? null] : [workspaceId ?? null],
  );
  const meetings = (meetingsRes.rows as any[]).map((r) => ({
    id: String(r.id),
    title: String(r.title),
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
  }));

  // judgments — 近 90 天 mn_judgments；若该 scope 关联的 meetings 之外查不到，则按 scope_id 直查
  let judgments: PromptCtx['judgments'] = [];
  try {
    const meetingIds = meetings.map((m) => m.id);
    if (meetingIds.length > 0) {
      // mn_judgments 列名: abstracted_from_meeting_id (不是 meeting_id);
      // 没有 kind 列, 用 domain (如"销售流程管理"/"产品策略/定价") 替代;
      // linked_meeting_ids[] 也算关联 (一个 judgment 可被多个会议引用)
      const r = await db.query(
        `SELECT COALESCE(NULLIF(domain, ''), 'general') AS kind, text, created_at
           FROM v_judgment_reuse
          WHERE created_at > NOW() - INTERVAL '90 days' AND ($2::uuid IS NULL OR workspace_id=$2::uuid)
            AND (
              abstracted_from_meeting_id::text = ANY($1::text[])
              OR linked_meetings::text[] && $1::text[]
            )
          ORDER BY created_at DESC
          LIMIT 80`,
        [meetingIds, workspaceId ?? null],
      );
      judgments = (r.rows as any[]).map((row) => ({
        kind: String(row.kind ?? 'general'),
        text: String(row.text ?? ''),
        createdAt: row.created_at ? new Date(row.created_at).toISOString() : '',
      }));
    }
  } catch {
    judgments = [];
  }

  // commitments
  let commitments: PromptCtx['commitments'] = [];
  try {
    const meetingIds = meetings.map((m) => m.id);
    if (meetingIds.length > 0) {
      // mn_commitments 列名: text/state/person_id (不是 what/status/owner_name)
      // owner_name 通过 JOIN mn_people.canonical_name 取
      const r = await db.query(
        `SELECT c.text, c.due_at, c.state AS status,
                c.owner_name
           FROM v_commitment_ledger c
          WHERE c.meeting_id::text = ANY($1::text[]) AND ($2::uuid IS NULL OR c.workspace_id=$2::uuid)
          ORDER BY c.created_at DESC
          LIMIT 30`,
        [meetingIds, workspaceId ?? null],
      );
      commitments = (r.rows as any[]).map((row) => ({
        text: String(row.text ?? ''),
        dueAt: row.due_at ? new Date(row.due_at).toISOString() : null,
        status: String(row.status ?? 'on_track'),
        ownerName: row.owner_name ? String(row.owner_name) : undefined,
      }));
    }
  } catch {
    commitments = [];
  }

  // directors — 严格按 workspace_id 隔离，避免跨工作区串入其他项目的董事或外脑名人
  let directors: PromptCtx['directors'] = [];
  try {
    const r = await db.query(
      `SELECT id::text AS id, name, role, weight FROM ceo_directors
        WHERE ($1::uuid IS NULL OR scope_id = $1::uuid)
          AND ($2::uuid IS NULL OR workspace_id = $2::uuid)
        ORDER BY weight DESC NULLS LAST LIMIT 12`,
      [scopeId, workspaceId ?? null],
    );
    directors = (r.rows as any[]).map((row) => ({
      id: String(row.id),
      name: String(row.name),
      role: row.role ? String(row.role) : null,
      weight: Number(row.weight ?? 1),
    }));
  } catch {
    directors = [];
  }

  // brief — 当前 draft（按 workspace_id 隔离）
  let brief: PromptCtx['brief'] = null;
  try {
    const r = await db.query(
      `SELECT id::text AS id, board_session, version, toc, page_count
         FROM ceo_briefs
        WHERE status = 'draft'
          AND ($1::uuid IS NULL OR scope_id = $1::uuid)
          AND ($2::uuid IS NULL OR workspace_id = $2::uuid)
        ORDER BY version DESC LIMIT 1`,
      [scopeId, workspaceId ?? null],
    );
    if (r.rows[0]) {
      brief = {
        id: String(r.rows[0].id),
        boardSession: r.rows[0].board_session ? String(r.rows[0].board_session) : null,
        version: Number(r.rows[0].version ?? 1),
        toc: r.rows[0].toc ?? [],
        pageCount: r.rows[0].page_count != null ? Number(r.rows[0].page_count) : null,
      };
    }
  } catch {
    brief = null;
  }

  // strategicLines
  let strategicLines: PromptCtx['strategicLines'] = [];
  try {
    const r = await db.query(
      `SELECT id::text AS id, name, kind, description FROM ceo_strategic_lines
        WHERE ($1::uuid IS NULL OR scope_id = $1::uuid)
          AND ($2::uuid IS NULL OR workspace_id=$2::uuid) AND status = 'active'
        ORDER BY established_at DESC LIMIT 10`,
      [scopeId, workspaceId ?? null],
    );
    strategicLines = (r.rows as any[]).map((row) => ({
      id: String(row.id),
      name: String(row.name),
      kind: row.kind as 'main' | 'branch' | 'drift',
      description: row.description ? String(row.description) : null,
    }));
  } catch {
    strategicLines = [];
  }

  // stakeholders
  let stakeholders: PromptCtx['stakeholders'] = [];
  try {
    const r = await db.query(
      `SELECT id::text AS id, name, kind, heat FROM ceo_stakeholders
        WHERE ($1::uuid IS NULL OR scope_id = $1::uuid)
          AND ($2::uuid IS NULL OR workspace_id=$2::uuid)
        ORDER BY heat DESC NULLS LAST LIMIT 12`,
      [scopeId, workspaceId ?? null],
    );
    stakeholders = (r.rows as any[]).map((row) => ({
      id: String(row.id),
      name: String(row.name),
      kind: String(row.kind),
      heat: Number(row.heat ?? 0),
    }));
  } catch {
    stakeholders = [];
  }

  // conceptDrifts — 知识轴 mn_concept_drifts，只取 med/high/critical
  // scopeId 给定 → 取 scope 内 + 全局（scope_id IS NULL）；scopeId null → 仅全局
  let conceptDrifts: PromptCtx['conceptDrifts'] = [];
  try {
    const r = await db.query(
      `SELECT id::text AS id,
              term,
              drift_severity,
              scope_id::text AS scope_id_text,
              first_observed_at,
              last_observed_at,
              definition_at_meeting
         FROM mn_concept_drifts cd
        WHERE drift_severity IN ('med','high','critical')
          AND ($1::uuid IS NULL OR scope_id IS NULL OR scope_id = $1::uuid)
          AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM mn_scopes s WHERE s.id=cd.scope_id AND s.workspace_id=$2::uuid)
               OR (cd.scope_id IS NULL AND jsonb_array_length(cd.definition_at_meeting)>0
                   AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(cd.definition_at_meeting) usage
                     WHERE NOT EXISTS (SELECT 1 FROM v_mn_meeting m WHERE m.id=usage->>'meeting_id' AND m.workspace_id=$2::uuid))))
        ORDER BY CASE drift_severity
                   WHEN 'critical' THEN 0
                   WHEN 'high'     THEN 1
                   WHEN 'med'      THEN 2
                   ELSE 3 END,
                 last_observed_at DESC NULLS LAST
        LIMIT 15`,
      [scopeId, workspaceId ?? null],
    );
    conceptDrifts = (r.rows as any[]).map((row) => {
      const defs: any[] = Array.isArray(row.definition_at_meeting) ? row.definition_at_meeting : [];
      const usageCount = defs.length;
      const misuses = defs.filter((d) => d?.correctly_used === false);
      const correct = defs.filter((d) => d?.correctly_used !== false);
      // 优先暴露错误用法，再补充正确用法到 3 条
      const picked = [...misuses.slice(0, 2), ...correct.slice(0, Math.max(0, 3 - Math.min(2, misuses.length)))].slice(0, 3);
      return {
        term: String(row.term),
        severity: row.drift_severity as 'med' | 'high' | 'critical',
        scopeId: row.scope_id_text ? String(row.scope_id_text) : null,
        firstObservedAt: row.first_observed_at ? new Date(row.first_observed_at).toISOString() : null,
        lastObservedAt: row.last_observed_at ? new Date(row.last_observed_at).toISOString() : null,
        usageCount,
        misuseCount: misuses.length,
        usages: picked.map((d: any) => ({
          meetingId: d?.meeting_id ? String(d.meeting_id) : null,
          observedAt: d?.observed_at ? String(d.observed_at) : null,
          outcome: String(d?.outcome ?? '').slice(0, 220),
          correctlyUsed: d?.correctly_used !== false,
          modelVariant: d?.model_variant ? String(d.model_variant) : null,
        })),
      };
    });
  } catch {
    conceptDrifts = [];
  }

  // counterfactuals — mn_counterfactuals 通过 mn_scope_members JOIN 到 scope
  // 优先取 next_validity_check_at 已到/临近，其次 unclear|invalid 状态
  let counterfactuals: PromptCtx['counterfactuals'] = [];
  try {
    const r = await db.query(
      scopeId
        ? `SELECT cf.id::text AS id,
                  cf.rejected_path,
                  cf.tracking_note,
                  cf.next_validity_check_at,
                  cf.current_validity,
                  cf.meeting_id::text AS meeting_id
             FROM mn_counterfactuals cf
             JOIN mn_scope_members sm ON sm.meeting_id::text = cf.meeting_id::text AND sm.workspace_id=cf.workspace_id
            WHERE sm.scope_id::text = $1::text
              AND ($2::uuid IS NULL OR cf.workspace_id=$2::uuid) AND cf.node_status = 'active'
              AND cf.current_validity IN ('unclear','invalid')
            ORDER BY (cf.next_validity_check_at <= NOW()) DESC NULLS LAST,
                     cf.next_validity_check_at ASC NULLS LAST,
                     cf.created_at DESC
            LIMIT 25`
        : `SELECT id::text AS id,
                  rejected_path,
                  tracking_note,
                  next_validity_check_at,
                  current_validity,
                  meeting_id::text AS meeting_id
             FROM mn_counterfactuals
            WHERE ($1::uuid IS NULL OR workspace_id=$1::uuid) AND node_status = 'active'
              AND current_validity IN ('unclear','invalid')
            ORDER BY (next_validity_check_at <= NOW()) DESC NULLS LAST,
                     next_validity_check_at ASC NULLS LAST,
                     created_at DESC
            LIMIT 25`,
      scopeId ? [scopeId, workspaceId ?? null] : [workspaceId ?? null],
    );
    counterfactuals = (r.rows as any[]).map((row) => ({
      id: String(row.id),
      rejectedPath: String(row.rejected_path ?? '').slice(0, 240),
      trackingNote: row.tracking_note ? String(row.tracking_note).slice(0, 240) : null,
      nextCheckAt: row.next_validity_check_at ? new Date(row.next_validity_check_at).toISOString() : null,
      currentValidity: (row.current_validity ?? 'unclear') as 'valid' | 'invalid' | 'unclear',
      meetingId: row.meeting_id ? String(row.meeting_id) : null,
    }));
  } catch {
    counterfactuals = [];
  }

  // topicLineages — App 2 故事线公开视图（ADR-006 P4.4），scope 内 + 全局，限定本工作区
  // 同一 topic 在 scope-bound + scope=NULL 都存在时, 按 (topic) 去重保留 scope-bound 那条
  // (mn 把 scope 内主题同时写到 NULL 全局表里，不去重会让 LLM 看重复条目)
  let topicLineages: PromptCtx['topicLineages'] = [];
  try {
    const r = await db.query(
      `SELECT DISTINCT ON (topic)
              topic,
              scope_id::text AS scope_id_text,
              health_state,
              mention_count,
              last_active_at,
              birth_meeting_id::text AS birth_meeting_id
         FROM v_content_storyline_lineage
        WHERE ($1::uuid IS NULL OR scope_id IS NULL OR scope_id = $1::uuid)
          AND ($2::uuid IS NULL OR workspace_id = $2::uuid)
          AND mention_count >= 2
        ORDER BY topic,
                 -- 优先选 scope-bound 行 (NULLS LAST 把 NULL 排到后面)
                 scope_id NULLS LAST,
                 last_active_at DESC NULLS LAST`,
      [scopeId, workspaceId ?? null],
    );
    topicLineages = (r.rows as any[])
      .map((row) => ({
        topic: String(row.topic),
        scopeId: row.scope_id_text ? String(row.scope_id_text) : null,
        healthState: row.health_state as 'alive' | 'endangered' | 'dead',
        mentionCount: Number(row.mention_count ?? 0),
        lastActiveAt: row.last_active_at ? new Date(row.last_active_at).toISOString() : null,
        birthMeetingId: row.birth_meeting_id ? String(row.birth_meeting_id) : null,
      }))
      // 二次排序: alive 优先 → mention_count 高优先
      .sort((a, b) => {
        const ord: Record<string, number> = { alive: 0, endangered: 1, dead: 2 };
        const dh = (ord[a.healthState] ?? 3) - (ord[b.healthState] ?? 3);
        if (dh !== 0) return dh;
        return b.mentionCount - a.mentionCount;
      })
      .slice(0, 12);
  } catch {
    topicLineages = [];
  }

  // consensusTracks — 知识轴 mn_consensus_tracks，scope 内 + 全局
  // 取最近 90 天内、按 (topic 优先 high consensus) → (低 consensus 视为 drift 候选)
  let consensusTracks: PromptCtx['consensusTracks'] = [];
  try {
    const r = await db.query(
      `SELECT topic,
              consensus_score,
              dominant_view,
              meeting_id::text AS meeting_id
         FROM mn_consensus_tracks ct
        WHERE ($1::uuid IS NULL OR scope_id IS NULL OR scope_id = $1::uuid)
          AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM v_mn_meeting m WHERE m.id=ct.meeting_id::text AND m.workspace_id=$2::uuid)
               OR (ct.meeting_id IS NULL AND EXISTS (SELECT 1 FROM mn_scopes s WHERE s.id=ct.scope_id AND s.workspace_id=$2::uuid)))
          AND created_at > NOW() - INTERVAL '90 days'
        ORDER BY ABS(consensus_score - 0.5) DESC,  -- 极端两侧（很共识 / 很分裂）优先
                 created_at DESC
        LIMIT 15`,
      [scopeId, workspaceId ?? null],
    );
    consensusTracks = (r.rows as any[]).map((row) => ({
      topic: String(row.topic),
      consensusScore: Number(row.consensus_score ?? 0.5),
      dominantView: row.dominant_view ? String(row.dominant_view).slice(0, 240) : null,
      meetingId: String(row.meeting_id),
    }));
  } catch {
    consensusTracks = [];
  }

  // L3 视图（G4.3）：决策 / 假设 / 问题 / 风险 / 个人可靠度 / 主体档案
  const l3 = await loadL3Context(db, { scopeId, workspaceId: workspaceId ?? null });

  return {
    scopeId,
    scopeName,
    l3,
    meetings,
    judgments,
    commitments,
    directors,
    brief,
    strategicLines,
    stakeholders,
    conceptDrifts,
    counterfactuals,
    topicLineages,
    knowledgeBrief: workspaceId
      ? await getCeoKnowledgeBrief(db, workspaceId, { scopeId, terms: topicLineages.slice(0, 3).map((t) => t.topic.slice(0, 20)) })
      : undefined,
    consensusTracks,
    runId,
    extra: extra ?? {},
  };
}
