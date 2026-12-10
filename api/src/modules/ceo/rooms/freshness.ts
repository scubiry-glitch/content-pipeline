// CEO 房间数据新鲜度 —— 每个房间关键表的最新写入时间
// 目的：房间页头如实显示"数据截至 X · N 天前"，替代悄悄回退示例数据。
// 一条 UNION ALL SQL 取齐全部表；DB 失败时降级为"未知"，不影响房间渲染。

import type { DatabaseAdapter } from '../types.js';
import { wsFilterClause } from '../shared/wsFilter.js';
import type { ViewMeta } from '../../../kernel/contracts/index.js';
import { roomViewMeta } from './viewMeta.js';

export type RoomId = 'compass' | 'boardroom' | 'tower' | 'war-room' | 'situation' | 'balcony';

interface SourceDef {
  table: string;
  /** 用于判断"最新写入"的时间表达式（列名已在白名单内，非用户输入） */
  tsExpr: string;
  label: string;
}

const SOURCES: Record<string, SourceDef> = {
  ceo_strategic_lines: { table: 'ceo_strategic_lines', tsExpr: 'GREATEST(created_at, updated_at)', label: '战略主线' },
  ceo_strategic_echos: { table: 'ceo_strategic_echos', tsExpr: 'GREATEST(created_at, updated_at)', label: '战略回响' },
  ceo_attention_alloc: { table: 'ceo_attention_alloc', tsExpr: 'created_at', label: '注意力分配' },
  ceo_briefs: { table: 'ceo_briefs', tsExpr: 'GREATEST(created_at, updated_at, generated_at)', label: '董事会简报' },
  // 关切：提出与回应都算一次写入（GREATEST 忽略 NULL，故 resolved_at 未填时取 raised_at）
  ceo_director_concerns: { table: 'ceo_director_concerns', tsExpr: 'GREATEST(raised_at, resolved_at)', label: '董事关切' },
  ceo_rebuttal_rehearsals: { table: 'ceo_rebuttal_rehearsals', tsExpr: 'created_at', label: '反驳预演' },
  ceo_boardroom_annotations: { table: 'ceo_boardroom_annotations', tsExpr: 'created_at', label: '外部批注' },
  mn_commitments: { table: 'mn_commitments', tsExpr: 'GREATEST(created_at, updated_at)', label: '承诺账本' },
  ceo_time_roi: { table: 'ceo_time_roi', tsExpr: 'computed_at', label: '时间 ROI' },
  ceo_formation_snapshots: { table: 'ceo_formation_snapshots', tsExpr: 'computed_at', label: '阵型快照' },
  ceo_war_room_sparks: { table: 'ceo_war_room_sparks', tsExpr: 'created_at', label: '灵光卡片' },
  ceo_sandbox_runs: { table: 'ceo_sandbox_runs', tsExpr: 'created_at', label: '兵棋推演' },
  ceo_stakeholders: { table: 'ceo_stakeholders', tsExpr: 'created_at', label: '利益相关方' },
  assets: { table: 'assets', tsExpr: 'GREATEST(created_at, updated_at)', label: '知识库资料' },
  v_mn_meeting: { table: 'v_mn_meeting', tsExpr: 'meeting_date', label: 'L0 外部实体' },
  ceo_external_signals: { table: 'ceo_external_signals', tsExpr: 'captured_at', label: '外部信号' },
  ceo_rubric_scores: { table: 'ceo_rubric_scores', tsExpr: 'computed_at', label: 'Rubric 评分' },
  ceo_prisms: { table: 'ceo_prisms', tsExpr: 'computed_at', label: '六棱镜' },
  ceo_balcony_reflections: { table: 'ceo_balcony_reflections', tsExpr: 'created_at', label: '阳台反思' },
  ceo_balcony_three_questions: { table: 'ceo_balcony_three_questions', tsExpr: 'generated_at', label: '三个问题' },
  // 房间标志 AI 功能（P5）：各自是本房间的数据源
  ceo_say_do_audits: { table: 'ceo_say_do_audits', tsExpr: 'generated_at', label: '言行对账' },
  ceo_blindspot_radars: { table: 'ceo_blindspot_radars', tsExpr: 'generated_at', label: '盲区雷达' },
  ceo_tower_delay_shapes: { table: 'ceo_tower_delay_shapes', tsExpr: 'generated_at', label: '拖延的形状' },
  ceo_war_room_premortems: { table: 'ceo_war_room_premortems', tsExpr: 'generated_at', label: '风险预演' },
  ceo_boardroom_consistency: { table: 'ceo_boardroom_consistency', tsExpr: 'generated_at', label: '口径一致性审查' },
};

// 塔台不含 ceo_time_roi：时间 ROI 面板已隐藏（P1 去伪，VITE_CEO_TIME_PANELS=1 才显示），
// 不能让一个看不见的面板把页头标成"过期"。
export const ROOM_FRESHNESS_SOURCES: Record<RoomId, string[]> = {
  compass: ['ceo_strategic_lines', 'ceo_strategic_echos', 'ceo_attention_alloc', 'ceo_say_do_audits'],
  boardroom: ['ceo_briefs', 'ceo_director_concerns', 'mn_commitments', 'ceo_rebuttal_rehearsals', 'ceo_boardroom_annotations', 'ceo_boardroom_consistency'],
  tower: ['mn_commitments', 'ceo_attention_alloc', 'ceo_tower_delay_shapes'],
  'war-room': ['ceo_formation_snapshots', 'ceo_war_room_sparks', 'ceo_sandbox_runs', 'ceo_war_room_premortems'],
  situation: ['assets', 'v_mn_meeting', 'ceo_external_signals', 'ceo_rubric_scores', 'ceo_blindspot_radars'],
  balcony: ['ceo_prisms', 'ceo_balcony_three_questions'],
};

export interface SourceFreshness {
  source: string;
  label: string;
  latest: string | null;
  stale: boolean;
}

export interface RoomFreshness {
  asOf: string | null;
  stale: boolean;
  sources: SourceFreshness[];
  staleSources: SourceFreshness[];
  /** 房间级 ViewMeta（ADR-006 P1.4）：empty / degraded / ok */
  meta: ViewMeta;
}

export interface RoomFreshnessResult {
  generatedAt: string;
  staleAfterDays: number;
  degraded: boolean;
  rooms: Record<RoomId, RoomFreshness>;
}

const DAY_MS = 86_400_000;

export async function getRoomFreshness(
  db: DatabaseAdapter,
  workspaceId: string | null,
  opts: { now?: Date; staleAfterDays?: number } = {},
): Promise<RoomFreshnessResult> {
  const now = opts.now ?? new Date();
  const staleAfterDays = opts.staleAfterDays ?? 14;
  const latestBySource = new Map<string, Date | null>();
  let degraded = false;

  const unions = Object.entries(SOURCES).map(
    ([key, def]) =>
      `SELECT '${key}'::text AS source, MAX(${def.tsExpr}) AS latest FROM ${def.table} WHERE ${wsFilterClause(1)}`,
  );
  try {
    const res = await db.query(unions.join('\nUNION ALL\n'), [workspaceId]);
    for (const row of res.rows as Array<{ source: string; latest: Date | string | null }>) {
      latestBySource.set(row.source, row.latest ? new Date(row.latest) : null);
    }
  } catch (err) {
    degraded = true;
    console.warn('[ceo/freshness] query failed, degrading to unknown:', (err as Error)?.message ?? err);
  }

  const isStale = (d: Date | null) => !d || now.getTime() - d.getTime() > staleAfterDays * DAY_MS;

  const rooms = {} as Record<RoomId, RoomFreshness>;
  for (const [room, keys] of Object.entries(ROOM_FRESHNESS_SOURCES) as Array<[RoomId, string[]]>) {
    const sources: SourceFreshness[] = keys.map((key) => {
      const latest = latestBySource.get(key) ?? null;
      return {
        source: key,
        label: SOURCES[key].label,
        latest: latest ? latest.toISOString() : null,
        stale: degraded ? false : isStale(latest),
      };
    });
    const dates = sources.map((s) => s.latest).filter((v): v is string => !!v).sort();
    const asOf = dates.length ? dates[dates.length - 1] : null;
    const staleSources = sources.filter((s) => s.stale);
    const stale = degraded ? false : isStale(asOf ? new Date(asOf) : null);
    rooms[room] = {
      asOf,
      stale,
      sources,
      staleSources,
      meta: roomViewMeta({ asOf, stale }, degraded),
    };
  }

  return { generatedAt: now.toISOString(), staleAfterDays, degraded, rooms };
}
