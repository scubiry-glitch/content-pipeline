// P0.1 — 租户隔离盘点与自动守卫测试（ADR-006 §3.5 / 006-execution-plan.md#P0.1）
//
// 规则：
//   1. 任何不在 GLOBAL_TABLE_WHITELIST 中的 public 业务表，都必须同时满足：
//        - 存在 workspace_id 列且 is_nullable = 'NO'
//        - relrowsecurity = true 且 relforcerowsecurity = true
//   2. 历史存量缺口登记在 KNOWN_GAPS（只减不增 ratchet）：
//        - 新建表如果不合规，本测试立即失败（RED）
//        - 一旦某张 KNOWN_GAPS 表被修复，测试会提示将其从 KNOWN_GAPS 移除
import 'dotenv/config';
import { describe, it, expect, afterAll } from 'vitest';
import { getClient } from '../../../src/db/connection.js';

export interface TableTenancyRow {
  table_name: string;
  has_workspace_id: boolean;
  ws_nullable: 'YES' | 'NO' | null;
  rls_enabled: boolean;
  rls_forced: boolean;
  policies: string;
}

/** 全局系统表 / 认证与租户拓扑表 / 公共字典表（不要求 workspace_id + RLS） */
export const GLOBAL_TABLE_WHITELIST = new Set<string>([
  // 系统与迁移 / LangGraph 框架状态
  'migrations',
  'checkpoint_migrations',
  'checkpoints',
  'checkpoint_blobs',
  'checkpoint_writes',
  // 认证与工作区拓扑
  'users',
  'user_identities',
  'auth_sessions',
  'auth_audit_log',
  'workspaces',
  'workspace_members',
  // 全局公共字典与规则
  'taxonomy_domains',
  'taxonomy_audit_log',
  'compliance_rules',
  'sensitive_words',
  'source_authority',
  'translation_cache',
  // 文档归档设置：来源跨工作区（ADR-006 P6.2）
  'content_archive_settings',
  'content_archive_settings_history',
]);

/**
 * 历史存量租户隔离缺口（只减不增 ratchet）。
 * ADR-006 §3.5 明确列出的 8 张表（content-library 5 张 + expert-library 3 张）均在此清单中，
 * 以及其他历史遗留/新增尚未补齐 RLS 的业务表。修复对应表后必须从此处删除。
 */
export const KNOWN_GAPS = new Set<string>([
  // --- ADR-006 §3.5: content-library 核心 5 表（隔离线 T2） ---
  'content_entities',
  'content_facts',
  'content_beliefs',
  'content_entity_relations',
  'content_production_log',
  // --- ADR-006 §3.5: expert-library 核心 3 表（隔离线 T3） ---
  'expert_knowledge_sources',
  'expert_invocations',
  'expert_feedback',
  // --- content-library 附属表 ---
  'content_entity_merge_candidates',
  'content_keyword_relations',
  'content_synthesis_cache',
  'content_topic_enrichments',
  'task_purpose_docs',
  // --- expert-library / 旧专家表 ---
  'expert_library',
  'expert_task_assignments',
  'experts',
  // --- meeting-notes 近期新增或历史未补 RLS 表 ---
  'mn_relations',
  'mn_name_ignore',
  'mn_unresolved_mentions',
  'mn_people_merge_candidates',
  'mn_people_not_same',
  'mn_people_backup_20261206',
  'mn_topic_lineage',
  'mn_model_hitrates',
  'mn_consensus_tracks',
  'mn_concept_drifts',
  'mn_external_experts',
  'mn_meeting_participants',
  'mn_meeting_shares',
  'mn_merge_log',
  // --- ceo 新增表 ---
  'ceo_l4_dirty',
  // --- assets / archive 附属表 ---
  'asset_ai_analysis',
  'asset_content_chunks',
  'asset_deep_analysis',
  'asset_directory_bindings',
  'asset_embeddings',
  'asset_library',
  'asset_quotes',
  'asset_themes',
  'asset_tracked_files',
  'archive_ingest_runs',
  'archive_raw_record_paths',
  'archive_raw_records',
  // --- App 4 内容生产与旧任务/评审表 ---
  'ai_task_recommendations',
  'blue_team_reviews',
  'draft_edits',
  'draft_generation_progress',
  'draft_intermediate_versions',
  'draft_revision_progress',
  'draft_revisions',
  'keyword_stats',
  'outline_comments',
  'outputs',
  'pipeline_tasks',
  'production_tasks',
  'question_decisions',
  'recommendation_logs',
  'report_hot_topic_relations',
  'reports',
  'research_annotations',
  'research_reports',
  'rss_fetch_logs',
  'sentiment_analysis',
  'task_archives',
  'task_logs',
  'task_queue',
  'task_review_progress',
  'themes',
  'web_search_results',
  'workflow_rules',
]);

export function inferModule(tableName: string): string {
  if (tableName.startsWith('mn_') || tableName.startsWith('meeting_note')) return 'meeting-notes';
  if (tableName.startsWith('ceo_')) return 'ceo';
  if (tableName.startsWith('content_') || tableName === 'task_purpose_docs') return 'content-library';
  if (tableName.startsWith('expert')) return 'expert-library';
  if (tableName.startsWith('kernel_')) return 'kernel';
  if (tableName.startsWith('asset') || tableName.startsWith('archive_')) return 'assets';
  if (['users', 'user_identities', 'auth_sessions', 'auth_audit_log', 'workspaces', 'workspace_members'].includes(tableName)) {
    return 'auth/tenancy';
  }
  if (['migrations', 'checkpoint_migrations', 'checkpoints', 'checkpoint_blobs', 'checkpoint_writes'].includes(tableName)) {
    return 'system';
  }
  if (['taxonomy_domains', 'taxonomy_audit_log', 'compliance_rules', 'sensitive_words', 'source_authority', 'translation_cache'].includes(tableName)) {
    return 'global-dict';
  }
  return 'core/studio';
}

export function isTableCompliant(row: TableTenancyRow): boolean {
  return (
    row.has_workspace_id &&
    row.ws_nullable === 'NO' &&
    row.rls_enabled &&
    row.rls_forced
  );
}

export function isPolicyFailOpen(policies: string): boolean {
  return /current_setting\('app\.workspace_id'.*IS NULL/i.test(policies);
}

export function evaluateTenancyGuard(
  rows: TableTenancyRow[],
  whitelist: Set<string> = GLOBAL_TABLE_WHITELIST,
  knownGaps: Set<string> = KNOWN_GAPS,
) {
  const newViolations: Array<{ table: string; reason: string }> = [];
  const staleKnownGaps: string[] = [];

  const rowMap = new Map(rows.map((r) => [r.table_name, r]));

  for (const row of rows) {
    if (whitelist.has(row.table_name)) continue;
    const compliant = isTableCompliant(row);
    if (!compliant && !knownGaps.has(row.table_name)) {
      const reasons: string[] = [];
      if (!row.has_workspace_id) reasons.push('缺少 workspace_id');
      else if (row.ws_nullable !== 'NO') reasons.push('workspace_id 可空');
      if (!row.rls_enabled) reasons.push('未开启 RLS');
      else if (!row.rls_forced) reasons.push('未开启 FORCE RLS');
      newViolations.push({ table: row.table_name, reason: reasons.join(', ') });
    }
    if (compliant && knownGaps.has(row.table_name)) {
      staleKnownGaps.push(row.table_name);
    }
  }

  // 已被删除的表也应从 KNOWN_GAPS 中移除
  for (const gap of knownGaps) {
    if (!rowMap.has(gap)) {
      // 允许本地库尚未跑某模块迁移时不误报缺失，只对已存在且已合规的表做 ratchet
    }
  }

  return { newViolations, staleKnownGaps };
}

describe('P0.1 租户隔离守卫逻辑（纯单测）', () => {
  it('拦截未登记的新不合规业务表', () => {
    const res = evaluateTenancyGuard([
      {
        table_name: 'brand_new_leaky_table',
        has_workspace_id: false,
        ws_nullable: null,
        rls_enabled: false,
        rls_forced: false,
        policies: '',
      },
    ]);
    expect(res.newViolations).toEqual([
      { table: 'brand_new_leaky_table', reason: '缺少 workspace_id, 未开启 RLS' },
    ]);
  });

  it('已修复的表留在 KNOWN_GAPS 时触发 ratchet 提醒', () => {
    const res = evaluateTenancyGuard([
      {
        table_name: 'content_facts',
        has_workspace_id: true,
        ws_nullable: 'NO',
        rls_enabled: true,
        rls_forced: true,
        policies: "ws_isolation:(workspace_id::text = current_setting('app.workspace_id', true))",
      },
    ]);
    expect(res.newViolations).toEqual([]);
    expect(res.staleKnownGaps).toEqual(['content_facts']);
  });

  it('KNOWN_GAPS 覆盖 ADR-006 §3.5 明确指出的 8 张核心表', () => {
    const adrTables = [
      'content_entities',
      'content_facts',
      'content_beliefs',
      'content_entity_relations',
      'content_production_log',
      'expert_knowledge_sources',
      'expert_invocations',
      'expert_feedback',
    ];
    for (const t of adrTables) {
      expect(KNOWN_GAPS.has(t), `${t} 应在 KNOWN_GAPS 中登记`).toBe(true);
    }
  });
});

let client: any = null;
try {
  client = await getClient();
} catch {
  client = null;
}

describe.skipIf(!client)('P0.1 租户隔离守卫（真库扫描）', () => {
  afterAll(async () => {
    try {
      client?.release?.();
    } catch {
      /* ignore */
    }
  });

  it('public schema 下不存在未登记的新不合规业务表，且 KNOWN_GAPS 只减不增', async () => {
    const res = await client.query(`
      SELECT
        c.relname AS table_name,
        (col.column_name IS NOT NULL) AS has_workspace_id,
        col.is_nullable AS ws_nullable,
        c.relrowsecurity AS rls_enabled,
        c.relforcerowsecurity AS rls_forced,
        COALESCE(
          (SELECT string_agg(p.policyname || ':' || COALESCE(p.qual, ''), ' | ')
             FROM pg_policies p
            WHERE p.schemaname = 'public' AND p.tablename = c.relname),
          ''
        ) AS policies
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN information_schema.columns col
        ON col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'workspace_id'
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      ORDER BY c.relname
    `);

    const rows = res.rows as TableTenancyRow[];
    expect(rows.length).toBeGreaterThan(50);

    const { newViolations, staleKnownGaps } = evaluateTenancyGuard(rows);
    expect(
      newViolations,
      `发现未登记的不合规业务表（新建表须带 workspace_id NOT NULL + FORCE RLS）：${JSON.stringify(newViolations)}`,
    ).toEqual([]);
    expect(
      staleKnownGaps,
      `以下表已合规，请从 KNOWN_GAPS 移除（ratchet 只减不增）：${staleKnownGaps.join(', ')}`,
    ).toEqual([]);
  });
});
