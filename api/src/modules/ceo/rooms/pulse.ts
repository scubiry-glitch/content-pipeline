// CEO 六房间实时脉冲总览（零 LLM）：一次读取 6 个标志 AI 功能最新结论 + 真实六棱镜分 + 本周规划台已入项
// 供 CEO 主页（5 秒总览）与 规划台（六室挑战一键入议程）消费。

import type { DatabaseAdapter } from '../types.js';
import type { RoomId } from './freshness.js';
import { planningPeriod } from '../planning/calendar.js';

export const FLAGSHIP_ROOM_SPECS: ReadonlyArray<{
  room: RoomId;
  axis: string;
  table: string;
  featureName: string;
  prismKey: 'direction' | 'board' | 'coord' | 'team' | 'ext' | 'self';
}> = [
  { room: 'compass',   axis: 'compass-say-do',          table: 'ceo_say_do_audits',           featureName: '言行对账',       prismKey: 'direction' },
  { room: 'boardroom', axis: 'boardroom-consistency',   table: 'ceo_boardroom_consistency',   featureName: '口径一致性审查', prismKey: 'board' },
  { room: 'tower',     axis: 'tower-delay-shape',       table: 'ceo_tower_delay_shapes',      featureName: '拖延的形状',     prismKey: 'coord' },
  { room: 'war-room',  axis: 'war-room-premortem',      table: 'ceo_war_room_premortems',     featureName: '事前验尸',       prismKey: 'team' },
  { room: 'situation', axis: 'situation-blindspot',     table: 'ceo_blindspot_radars',        featureName: '盲区雷达',       prismKey: 'ext' },
  { room: 'balcony',   axis: 'balcony-three-questions', table: 'ceo_balcony_three_questions', featureName: '三个问题',       prismKey: 'self' },
];

export interface RoomPulseItem {
  room: RoomId;
  axis: string;
  featureName: string;
  rowId: string | null;
  headline: string | null;
  topQuestion: string | null;
  findingCount: number;
  highSeverityCount: number;
  generatedAt: string | null;
  degraded: boolean;
  prismScore: number | null;
}

export interface RoomsPulseResult {
  generatedAt: string;
  weekStart: string;
  plannedCount: number;
  savedSourceKeys: string[];
  prismComputedAt: string | null;
  rooms: Record<RoomId, RoomPulseItem>;
}

/** 纯函数：从任意一个标志 AI 表的最新行抽出统一脉冲摘要 */
export function extractRoomPulse(
  spec: (typeof FLAGSHIP_ROOM_SPECS)[number],
  row: { id?: string; generated_at?: string | Date; payload?: any } | null,
  prismScore: number | null,
): RoomPulseItem {
  const p = row?.payload ?? null;
  const questions = Array.isArray(p?.questions) ? p.questions : [];
  const firstQ = questions[0];
  const topQuestion = typeof firstQ?.q === 'string'
    ? firstQ.q.trim()
    : typeof firstQ?.question === 'string'
      ? firstQ.question.trim()
      : null;
  const findings = Array.isArray(p?.findings)
    ? p.findings
    : Array.isArray(p?.observations)
      ? p.observations
      : [];
  const highSeverityCount = findings.filter((f: any) => f?.severity === 'high').length;
  const generatedAt = p?.generatedAt
    ? String(p.generatedAt)
    : row?.generated_at
      ? new Date(row.generated_at).toISOString()
      : null;

  return {
    room: spec.room,
    axis: spec.axis,
    featureName: spec.featureName,
    rowId: row?.id ? String(row.id) : null,
    headline: typeof p?.headline === 'string' && p.headline.trim() ? p.headline.trim() : null,
    topQuestion,
    findingCount: findings.length,
    highSeverityCount,
    generatedAt,
    degraded: Boolean(p?.degraded),
    prismScore,
  };
}

export async function getRoomsPulse(
  db: DatabaseAdapter,
  workspaceId: string | null,
  opts: { now?: Date } = {},
): Promise<RoomsPulseResult> {
  const now = opts.now ?? new Date();
  const { weekStart } = planningPeriod(now.toISOString());

  // 1. 最新六棱镜真实分数（替代首页硬编码）
  let prismRow: any = null;
  try {
    const pr = await db.query(
      `SELECT alignment, board_score, coord, team, ext, self, computed_at
         FROM ceo_prisms
        WHERE ($1::uuid IS NULL OR workspace_id = $1::uuid)
        ORDER BY computed_at DESC NULLS LAST
        LIMIT 1`,
      [workspaceId],
    );
    prismRow = pr.rows[0] ?? null;
  } catch { /* ignore */ }

  const prismByKey: Record<string, number | null> = {
    direction: prismRow?.alignment != null ? Number(prismRow.alignment) : null,
    board:     prismRow?.board_score != null ? Number(prismRow.board_score) : null,
    coord:     prismRow?.coord != null ? Number(prismRow.coord) : null,
    team:      prismRow?.team != null ? Number(prismRow.team) : null,
    ext:       prismRow?.ext != null ? Number(prismRow.ext) : null,
    self:      prismRow?.self != null ? Number(prismRow.self) : null,
  };

  // 2. 并行读取 6 张标志 AI 表最新行
  const latestRows = await Promise.all(
    FLAGSHIP_ROOM_SPECS.map(async (spec) => {
      try {
        const r = await db.query(
          `SELECT id::text, generated_at, payload
             FROM ${spec.table}
            WHERE ($1::uuid IS NULL OR workspace_id = $1::uuid)
            ORDER BY generated_at DESC
            LIMIT 1`,
          [workspaceId],
        );
        return r.rows[0] ?? null;
      } catch {
        return null;
      }
    }),
  );

  // 3. 本周规划台已入项（用于首页/规划台展示“已纳入本周”）
  let savedSourceKeys: string[] = [];
  try {
    const ag = await db.query(
      `SELECT source_key FROM ceo_planning_items
        WHERE week_start = $2::date
          AND ($1::uuid IS NULL OR workspace_id = $1::uuid)`,
      [workspaceId, weekStart],
    );
    savedSourceKeys = ag.rows.map((r: any) => String(r.source_key));
  } catch { /* ignore */ }

  const rooms = {} as Record<RoomId, RoomPulseItem>;
  FLAGSHIP_ROOM_SPECS.forEach((spec, idx) => {
    rooms[spec.room] = extractRoomPulse(spec, latestRows[idx], prismByKey[spec.prismKey] ?? null);
  });

  return {
    generatedAt: now.toISOString(),
    weekStart,
    plannedCount: savedSourceKeys.length,
    savedSourceKeys,
    prismComputedAt: prismRow?.computed_at ? new Date(prismRow.computed_at).toISOString() : null,
    rooms,
  };
}
