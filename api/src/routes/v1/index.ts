// api/src/routes/v1/index.ts
// /api/v1 稳定契约路由（ADR-006 P1.7）
// 独立存放，严格遵循规则 9：从认证上下文取 workspaceId 并显式传给查询层，所有列表/详情附带 ViewMeta。

import type { FastifyInstance } from 'fastify';
import { query as defaultQuery } from '../../db/connection.js';
import { authenticate } from '../../middleware/auth.js';
import { currentWorkspaceId } from '../../kernel/workspace/index.js';
import { buildViewMeta } from '../../kernel/contracts/index.js';
import {
  readL3View,
  getMeetingTopicBriefs,
  getScopeTopicBriefs,
  type L3ViewName,
} from '../../modules/meeting-notes/index.js';
import { V1_CEO_ROOMS, V1_LEDGER_KINDS } from './schema.js';

export interface V1RoutesDeps {
  dbQuery?: (sql: string, params?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
}

const LEDGER_VIEW_MAP: Record<(typeof V1_LEDGER_KINDS)[number], L3ViewName> = {
  commitments: 'v_commitment_ledger',
  decisions: 'v_decision_lineage',
  assumptions: 'v_assumption_status',
  questions: 'v_question_ledger',
  risks: 'v_risk_heat',
  judgments: 'v_judgment_reuse',
};

const ROOM_PRIMARY_VIEW: Record<(typeof V1_CEO_ROOMS)[number], L3ViewName> = {
  compass: 'v_decision_lineage',
  boardroom: 'v_commitment_ledger',
  tower: 'v_commitment_ledger',
  'war-room': 'v_judgment_reuse',
  situation: 'v_risk_heat',
  balcony: 'v_person_reliability',
  panorama: 'v_decision_lineage',
};

export function createV1Routes(deps: V1RoutesDeps = {}) {
  const dbQuery = deps.dbQuery ?? defaultQuery;
  const db = { query: dbQuery };

  return async function v1Routes(fastify: FastifyInstance): Promise<void> {
    fastify.addHook('preHandler', authenticate);

    // 1. 会议列表
    fastify.get('/meetings', async (request) => {
      const wsId = currentWorkspaceId(request);
      const q = (request.query as Record<string, string | undefined>) ?? {};
      const limit = Math.min(Math.max(1, Number(q.limit) || 20), 100);
      const offset = Math.max(0, Number(q.offset) || 0);

      const where = wsId
        ? `WHERE (m.workspace_id = $1::uuid OR m.workspace_id IN (SELECT id FROM workspaces WHERE is_shared))`
        : ``;
      const listParams = wsId ? [wsId, limit, offset] : [limit, offset];
      const countParams = wsId ? [wsId] : [];
      const limitIdx = wsId ? 2 : 1;
      const offsetIdx = wsId ? 3 : 2;

      const [rowsRes, countRes] = await Promise.all([
        dbQuery(
          `SELECT m.id::text AS id, m.title, m.meeting_date,
                  a.metadata->'analysis'->'_generated'->>'by' AS source,
                  m.created_at, a.updated_at
             FROM v_mn_meeting m
             LEFT JOIN assets a ON a.id::text = m.id::text
             ${where}
            ORDER BY m.created_at DESC
            LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
          listParams,
        ),
        dbQuery(`SELECT COUNT(*)::int AS total FROM v_mn_meeting m ${where}`, countParams),
      ]);

      const items = rowsRes.rows ?? [];
      const total = Number(countRes.rows?.[0]?.total ?? items.length);
      return {
        items,
        total,
        meta: buildViewMeta(items),
      };
    });

    // 2. 会议详情
    fastify.get<{ Params: { id: string } }>('/meetings/:id', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const { id } = request.params;
      const sql = wsId
        ? `SELECT m.id::text AS id, m.title, a.content, a.metadata,
                  m.meeting_date,
                  a.metadata->'analysis'->'_generated'->>'by' AS source,
                  m.created_at, a.updated_at
             FROM v_mn_meeting m
             LEFT JOIN assets a ON a.id::text = m.id::text
            WHERE m.id::text = $1
              AND (m.workspace_id = $2::uuid OR m.workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
            LIMIT 1`
        : `SELECT m.id::text AS id, m.title, a.content, a.metadata,
                  m.meeting_date,
                  a.metadata->'analysis'->'_generated'->>'by' AS source,
                  m.created_at, a.updated_at
             FROM v_mn_meeting m
             LEFT JOIN assets a ON a.id::text = m.id::text
            WHERE m.id::text = $1
            LIMIT 1`;

      const res = await dbQuery(sql, wsId ? [id, wsId] : [id]);
      const meeting = res.rows?.[0];
      if (!meeting) {
        return reply.code(404).send({ error: 'Not Found', code: 'MEETING_NOT_FOUND' });
      }
      return {
        meeting,
        meta: buildViewMeta([meeting]),
      };
    });

    // 2b. 会议议题优先视图（ADR-006 P2.2，零 LLM）
    fastify.get<{ Params: { id: string } }>('/meetings/:id/topics', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const res = await getMeetingTopicBriefs(db, wsId, request.params.id);
      if (!res) {
        return reply.code(404).send({ error: 'Not Found', code: 'MEETING_NOT_FOUND' });
      }
      return res;
    });

    // 2c. Scope 议题优先视图（ADR-006 P2.2，零 LLM）
    fastify.get<{ Params: { id: string } }>('/scopes/:id/topics', async (request, reply) => {
      const wsId = currentWorkspaceId(request);
      const res = await getScopeTopicBriefs(db, wsId, request.params.id);
      if (!res) {
        return reply.code(404).send({ error: 'Not Found', code: 'SCOPE_NOT_FOUND' });
      }
      return res;
    });

    // 3. L3 账本读取
    fastify.get<{ Params: { kind: string } }>('/ledger/:kind', async (request, reply) => {
      const kind = request.params.kind as (typeof V1_LEDGER_KINDS)[number];
      const view = LEDGER_VIEW_MAP[kind];
      if (!view) {
        return reply.code(400).send({
          error: 'Bad Request',
          code: 'INVALID_LEDGER_KIND',
          message: `Unsupported ledger kind: ${request.params.kind}`,
        });
      }
      const wsId = currentWorkspaceId(request);
      const q = (request.query as Record<string, string | undefined>) ?? {};
      const res = await readL3View(db, view, {
        workspaceId: wsId,
        scopeId: q.scopeId ?? null,
        limit: Number(q.limit) || 50,
      });
      return {
        kind,
        items: res.items,
        meta: res.meta,
      };
    });

    // 4. CEO 房间摘要读取
    fastify.get<{ Params: { room: string } }>('/ceo/rooms/:room/summary', async (request, reply) => {
      const room = request.params.room as (typeof V1_CEO_ROOMS)[number];
      if (!V1_CEO_ROOMS.includes(room)) {
        return reply.code(400).send({
          error: 'Bad Request',
          code: 'INVALID_CEO_ROOM',
          message: `Unsupported CEO room: ${request.params.room}`,
        });
      }
      const wsId = currentWorkspaceId(request);
      const q = (request.query as Record<string, string | undefined>) ?? {};
      const scopeId = q.scopeId ?? null;

      const [viewRes, dirtyRes] = await Promise.all([
        readL3View(db, ROOM_PRIMARY_VIEW[room], {
          workspaceId: wsId,
          scopeId,
          limit: 50,
        }),
        dbQuery(
          `SELECT scope_id::text AS scope_id, axis, room, dirty_at, reason, mark_count,
                  COALESCE(basis_changed, FALSE) AS basis_changed
             FROM ceo_l4_dirty
            WHERE room = $1
              AND (cleared_at IS NULL OR dirty_at > cleared_at)
              AND ($2::uuid IS NULL OR workspace_id = $2::uuid)
              AND ($3::uuid IS NULL OR scope_id IS NULL OR scope_id = $3::uuid)
            ORDER BY dirty_at DESC`,
          [room, wsId, scopeId],
        ).catch(() => ({ rows: [] })),
      ]);

      return {
        room,
        dirty: dirtyRes.rows ?? [],
        items: viewRes.items,
        meta: viewRes.meta,
      };
    });
  };
}

export const v1Routes = createV1Routes();
