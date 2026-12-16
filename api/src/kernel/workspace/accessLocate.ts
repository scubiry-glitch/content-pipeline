// api/src/kernel/workspace/accessLocate.ts
// GET /api/v1/workspace-access/locate — 跨工作区访问诊断。
// 当用户打开页面无权访问/404 时，仅在当前用户已加入的其他工作区内检查资源归属，
// 绝不探测或暴露用户未加入的工作区是否存在该资源。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate } from '../../middleware/auth.js';
import { buildViewMeta } from '../contracts/index.js';

export interface WorkspaceAccessQueryable {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number | null }>;
}

export type WorkspaceTxRunner = <T>(
  workspaceId: string,
  task: (db: WorkspaceAccessQueryable) => Promise<T>,
) => Promise<T>;

export interface WorkspaceAccessRouteDeps {
  runInWorkspace: WorkspaceTxRunner;
  /** 测试场景可传 true 跳过默认 authenticate hook（由测试自注入 request.auth） */
  skipAuthHook?: boolean;
}

export const RESOURCE_ACCESS_KINDS = [
  'meeting',
  'person',
  'scope',
  'knowledge_node',
  'storyline',
  'sandbox',
  'expert',
  'task',
  'asset',
  'hot_topic',
] as const;

export type ResourceAccessKind = (typeof RESOURCE_ACCESS_KINDS)[number];

const KNOWLEDGE_SOURCE_KINDS = [
  'document',
  'discussion',
  'meeting_question',
  'meeting_signal',
] as const;

const locateQuerySchema = z.object({
  kind: z.enum(RESOURCE_ACCESS_KINDS),
  id: z.string().trim().min(1).max(256),
  sourceKind: z.enum(KNOWLEDGE_SOURCE_KINDS).optional(),
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface WorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  role: 'owner' | 'admin' | 'member';
}

const SIGNAL_TABLES: ReadonlyArray<{ table: string; meetingCol: string; lifecycle: boolean }> = [
  { table: 'mn_decisions', meetingCol: 'meeting_id', lifecycle: true },
  { table: 'mn_assumptions', meetingCol: 'meeting_id', lifecycle: true },
  { table: 'mn_tensions', meetingCol: 'meeting_id', lifecycle: false },
  { table: 'mn_judgments', meetingCol: 'abstracted_from_meeting_id', lifecycle: true },
  { table: 'mn_commitments', meetingCol: 'meeting_id', lifecycle: true },
  { table: 'mn_counterfactuals', meetingCol: 'meeting_id', lifecycle: true },
];

const STORYLINE_FALLBACK_TABLES: ReadonlyArray<string> = [
  'content_storyline_confirmed_goals',
  'content_storyline_subject_assignments',
  'content_storyline_summaries',
];

function isMissingRelationError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return code === '42P01' || code === '42703';
}

async function hasRow(
  db: WorkspaceAccessQueryable,
  sql: string,
  params: unknown[],
  optional = false,
): Promise<boolean> {
  try {
    const res = await db.query(sql, params);
    return res.rows.length > 0;
  } catch (err) {
    if (optional && isMissingRelationError(err)) return false;
    throw err;
  }
}

async function existsInWorkspace(
  db: WorkspaceAccessQueryable,
  workspaceId: string,
  kind: ResourceAccessKind,
  id: string,
  sourceKind?: (typeof KNOWLEDGE_SOURCE_KINDS)[number],
): Promise<boolean> {
  switch (kind) {
    case 'meeting':
    case 'asset':
      return hasRow(
        db,
        `SELECT 1 FROM assets WHERE id = $1 AND workspace_id = $2::uuid AND is_deleted IS NOT TRUE LIMIT 1`,
        [id, workspaceId],
      );
    case 'person':
      if (!UUID_RE.test(id)) return false;
      return hasRow(
        db,
        `SELECT 1 FROM mn_people WHERE id = $1::uuid AND workspace_id = $2::uuid LIMIT 1`,
        [id, workspaceId],
      );
    case 'scope':
      if (!UUID_RE.test(id)) return false;
      return hasRow(
        db,
        `SELECT 1 FROM mn_scopes WHERE id = $1::uuid AND workspace_id = $2::uuid LIMIT 1`,
        [id, workspaceId],
      );
    case 'sandbox':
      if (!UUID_RE.test(id)) return false;
      return hasRow(
        db,
        `SELECT 1 FROM ceo_sandbox_runs WHERE id = $1::uuid AND workspace_id = $2::uuid LIMIT 1`,
        [id, workspaceId],
      );
    case 'expert':
      return hasRow(
        db,
        `SELECT 1 FROM expert_profiles WHERE expert_id = $1 AND workspace_id = $2::uuid AND is_active LIMIT 1`,
        [id, workspaceId],
      );
    case 'task':
      return hasRow(
        db,
        `SELECT 1 FROM tasks WHERE id = $1 AND workspace_id = $2::uuid LIMIT 1`,
        [id, workspaceId],
      );
    case 'hot_topic':
      return hasRow(
        db,
        `SELECT 1 FROM hot_topics WHERE id = $1 AND workspace_id = $2::uuid LIMIT 1`,
        [id, workspaceId],
      );
    case 'knowledge_node': {
      const effectiveSource = sourceKind ?? 'document';
      if (effectiveSource === 'meeting_question') {
        if (!UUID_RE.test(id)) return false;
        return hasRow(
          db,
          `SELECT 1 FROM v_question_ledger WHERE id = $1::uuid AND workspace_id = $2::uuid LIMIT 1`,
          [id, workspaceId],
          true,
        );
      }
      if (effectiveSource === 'meeting_signal') {
        if (!UUID_RE.test(id)) return false;
        for (const src of SIGNAL_TABLES) {
          const activeClause = src.lifecycle ? ` AND x.node_status = 'active'` : '';
          const hit = await hasRow(
            db,
            `SELECT 1 FROM ${src.table} x
               JOIN assets a ON a.id = x.${src.meetingCol}::text AND a.is_deleted IS NOT TRUE
              WHERE x.id = $1::uuid AND a.workspace_id = $2::uuid${activeClause}
              LIMIT 1`,
            [id, workspaceId],
            true,
          );
          if (hit) return true;
        }
        return false;
      }
      if (effectiveSource === 'discussion') {
        return hasRow(
          db,
          `SELECT 1 FROM assets a
            WHERE a.id = $1 AND a.workspace_id = $2::uuid
              AND a.source_kind = 'discussion' AND a.confidentiality = 'public'
              AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
            LIMIT 1`,
          [id, workspaceId],
        );
      }
      return hasRow(
        db,
        `SELECT 1 FROM content_document_candidates c
           JOIN assets a ON (a.workspace_id, a.id) = (c.workspace_id, c.asset_id)
          WHERE c.workspace_id = $2::uuid AND a.id = $1
            AND c.facts_state = 'cited' AND a.confidentiality = 'public'
            AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
          LIMIT 1`,
        [id, workspaceId],
        true,
      );
    }
    case 'storyline': {
      const primary = await hasRow(
        db,
        `SELECT 1 FROM content_storylines WHERE (id::text = $1 OR topic_key = $1) AND workspace_id = $2::uuid LIMIT 1`,
        [id, workspaceId],
        true,
      );
      if (primary) return true;
      for (const table of STORYLINE_FALLBACK_TABLES) {
        const hit = await hasRow(
          db,
          `SELECT 1 FROM ${table} WHERE line_key = $1 AND workspace_id = $2::uuid LIMIT 1`,
          [id, workspaceId],
          true,
        );
        if (hit) return true;
      }
      return false;
    }
  }
}

function toSummary(ws: WorkspaceSummary): WorkspaceSummary {
  return { id: ws.id, name: ws.name, slug: ws.slug, role: ws.role };
}

// 经 fastify.register 注册的插件声明 2 个形参时必须为 async，避免 avvio 按回调式等待 done()。
export async function registerWorkspaceAccessRoutes(
  fastify: FastifyInstance,
  deps: WorkspaceAccessRouteDeps,
): Promise<void> {
  if (!deps.skipAuthHook) {
    fastify.addHook('preHandler', authenticate);
  }

  fastify.get('/locate', async (request, reply) => {
    reply.header('cache-control', 'no-store');

    const parsed = locateQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Bad Request',
        code: 'INVALID_INPUT',
        message: 'kind and id are required',
      });
    }

    const { kind, id, sourceKind } = parsed.data;
    const auth = request.auth;
    const meta = buildViewMeta([{ updated_at: new Date().toISOString() }]);

    if (!auth || auth.via !== 'session') {
      return {
        status: 'no_access' as const,
        currentWorkspace: null,
        targetWorkspace: null,
        candidateWorkspaces: [] as WorkspaceSummary[],
        hasAnyWorkspace: auth?.via === 'api-key',
        meta,
      };
    }

    const memberWorkspaces = auth.workspaces.map(toSummary);
    const currentWorkspace = auth.workspace ? toSummary(auth.workspace) : null;

    if (memberWorkspaces.length === 0) {
      return {
        status: 'no_workspace' as const,
        currentWorkspace: null,
        targetWorkspace: null,
        candidateWorkspaces: [] as WorkspaceSummary[],
        hasAnyWorkspace: false,
        meta,
      };
    }

    // 1) 先核验当前工作区：若资源就在当前工作区，避免误导用户切换
    if (currentWorkspace && memberWorkspaces.some((w) => w.id === currentWorkspace.id)) {
      const inCurrent = await deps.runInWorkspace(currentWorkspace.id, (db) =>
        existsInWorkspace(db, currentWorkspace.id, kind, id, sourceKind),
      );
      if (inCurrent) {
        return {
          status: 'in_current_workspace' as const,
          currentWorkspace,
          targetWorkspace: currentWorkspace,
          candidateWorkspaces: [currentWorkspace],
          hasAnyWorkspace: true,
          meta,
        };
      }
    }

    // 2) 仅在当前用户已加入的其他工作区中查找归属；storyline 语义 key 可能跨区同名，收集全部匹配项
    const otherWorkspaces = memberWorkspaces.filter((w) => w.id !== currentWorkspace?.id);
    const collectAll = kind === 'storyline';
    const matches: WorkspaceSummary[] = [];

    for (const ws of otherWorkspaces) {
      const hit = await deps.runInWorkspace(ws.id, (db) =>
        existsInWorkspace(db, ws.id, kind, id, sourceKind),
      );
      if (hit) {
        matches.push(ws);
        if (!collectAll) break;
      }
    }

    if (matches.length > 0) {
      return {
        status: 'switch_workspace' as const,
        currentWorkspace,
        targetWorkspace: matches[0],
        candidateWorkspaces: matches,
        hasAnyWorkspace: true,
        meta,
      };
    }

    return {
      status: 'no_access' as const,
      currentWorkspace,
      targetWorkspace: null,
      candidateWorkspaces: [] as WorkspaceSummary[],
      hasAnyWorkspace: true,
      meta,
    };
  });
}
