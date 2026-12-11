// CEO 六房间实时脉冲总览（零 LLM）：一次读取 6 个标志 AI 功能最新结论 + 真实六棱镜分 + 本周规划台已入项
// 供 CEO 主页（5 秒总览）与 规划台（六室挑战一键入议程）消费。

import type { DatabaseAdapter } from '../types.js';
import type { RoomId } from './freshness.js';
import { planningPeriod } from '../planning/calendar.js';
import { findingKey, payloadFindings, roomFindingsKey } from '../shared/findingKey.js';
import { isMuted, listFindingStates } from './findingStates.js';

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
  { room: 'war-room',  axis: 'war-room-premortem',      table: 'ceo_war_room_premortems',     featureName: '风险预演',       prismKey: 'team' },
  { room: 'situation', axis: 'situation-blindspot',     table: 'ceo_blindspot_radars',        featureName: '盲区雷达',       prismKey: 'ext' },
  { room: 'balcony',   axis: 'balcony-three-questions', table: 'ceo_balcony_three_questions', featureName: '三个问题',       prismKey: 'self' },
];

export interface RoomPulseItem {
  room: RoomId;
  axis: string;
  featureName: string;
  rowId: string | null;
  inputHint?: string;
  headline: string | null;
  topQuestion: string | null;
  findingCount: number;
  highSeverityCount: number;
  generatedAt: string | null;
  /** 模型生成降级（只有规则层结论）。与"陈旧"无关 */
  degraded: boolean;
  /** 结论超过 STALE_DAYS 天未更新，或没有生成时间：不进"今日先看"与晨间卡 */
  stale: boolean;
  /** 没有任何证据的 high：不计入 highSeverityCount（审计 §12 H-4 / D-H3） */
  unevidencedHighCount: number;
  prismScore: number | null;
  /** 结果表查询失败（区别于"尚未生成"：rowId 为空且 loadFailed=false 才是真的没有） */
  loadFailed: boolean;
  /**
   * 纳入规划台时的 source_key。挂在本次 finding 集合的稳定身份上（G-F1），
   * 重算换了 rowId 但 finding 集合不变，办结仍有效。没有 finding 时回退 manual:<rowId>。
   */
  agendaKey: string | null;
  /** 与上一版结果相比新出现的 finding 数；没有上一版时为 null（G-F2） */
  newCount: number | null;
  /** 上一版就有、这一版仍在的 finding 数 */
  persistingCount: number | null;
  /** 上一版有、这一版消失的 finding 数 */
  resolvedCount: number | null;
  /** 用户标了"知道了"或"暂时别提"（仍生效）的 finding 数；它们不计入 highSeverityCount */
  mutedCount: number;
}

/** 房间之外的数据源读取失败：六棱镜分 / 规划台议程（办结状态）/ 运行记录（待补资料提示）/ finding 用户状态 */
export type PulseSource = 'prisms' | 'planning' | 'runs' | 'states';

export interface RoomsPulseResult {
  generatedAt: string;
  weekStart: string;
  plannedCount: number;
  savedSourceKeys: string[];
  /** 近 14 天已在规划台标为 done 的 source_key（反向闭环：首页/房间展示“已收口”） */
  doneSourceKeys: string[];
  prismComputedAt: string | null;
  rooms: Record<RoomId, RoomPulseItem>;
  /** 读取失败的数据源；为空表示全部读到 */
  failedSources: PulseSource[];
  /** 首页"今日先看"与飞书晨间卡共用的推荐房间（pickPriorityRoom） */
  priorityRoom: RoomId | null;
}

/**
 * 判断房间是否已在规划台收口时要查的 source_key：当前 agendaKey，加上旧格式 manual:<rowId>
 * （G-F1 之前前端按结果行 id 写入，已有的办结记录继续有效）。
 * 飞书晨间卡曾按 `room.<room>:<rowId>` 判办结，全仓库没有写入方（审计 §12 H-2）。
 */
export function roomAgendaKeys(item: Pick<RoomPulseItem, 'agendaKey' | 'rowId'>): string[] {
  const keys: string[] = [];
  if (item.agendaKey) keys.push(item.agendaKey);
  if (item.rowId && item.agendaKey !== `manual:${item.rowId}`) keys.push(`manual:${item.rowId}`);
  return keys;
}

/**
 * "今日先看"：首页与飞书晨间卡的唯一推荐口径（审计 §12 H-1 / D-H1）。
 * 候选：有结论、读取成功、未陈旧、未在规划台办结、并非全部 finding 都已"知道了 / 别再提"
 * （high 数只含有证据且未被处理的条目）。
 * 排序：high 数多者优先 → 棱镜分低者优先（无分排后）→ 发现数多者优先。
 */
export function pickPriorityRoom(
  pulse: Pick<RoomsPulseResult, 'rooms'> & { doneSourceKeys?: string[] },
): RoomPulseItem | null {
  const done = new Set(pulse.doneSourceKeys ?? []);
  const prism = (i: RoomPulseItem) => (i.prismScore == null ? Number.POSITIVE_INFINITY : i.prismScore);
  const candidates = Object.values(pulse.rooms)
    .filter((i): i is RoomPulseItem => Boolean(i?.headline && i.rowId && !i.loadFailed && !i.stale
      && !(i.findingCount > 0 && i.mutedCount >= i.findingCount)
      && !roomAgendaKeys(i).some((k) => done.has(k))))
    .sort((a, b) =>
      b.highSeverityCount - a.highSeverityCount
      || prism(a) - prism(b)
      || b.findingCount - a.findingCount);
  return candidates[0] ?? null;
}

/** 结论超过这么多天未更新即视为陈旧（与规划台"近 14 天已办结"回看窗口一致，D-H2） */
export const STALE_DAYS = 14;

const hasEvidence = (f: any) => Array.isArray(f?.evidence) && f.evidence.length > 0;

/** 纯函数：从任意一个标志 AI 表的最新行抽出统一脉冲摘要 */
export function extractRoomPulse(
  spec: (typeof FLAGSHIP_ROOM_SPECS)[number],
  row: { id?: string; generated_at?: string | Date; payload?: any } | null,
  prismScore: number | null,
  loadFailed = false,
  now: Date = new Date(),
  ctx: { previousPayload?: any; muted?: ReadonlySet<string> } = {},
): RoomPulseItem {
  const p = row?.payload ?? null;
  const questions = Array.isArray(p?.questions) ? p.questions : [];
  const firstQ = questions[0];
  const topQuestion = typeof firstQ?.q === 'string'
    ? firstQ.q.trim()
    : typeof firstQ?.question === 'string'
      ? firstQ.question.trim()
      : null;
  const findings = payloadFindings(p);
  const keyOf = (f: unknown) => findingKey(spec.room, f as Record<string, unknown>);
  const muted = ctx.muted ?? new Set<string>();
  const isMutedFinding = (f: unknown) => muted.has(keyOf(f));
  const highs = findings.filter((f: any) => f?.severity === 'high');
  const highSeverityCount = highs.filter((f) => hasEvidence(f) && !isMutedFinding(f)).length;
  const unevidencedHighCount = highs.filter((f) => !hasEvidence(f)).length;
  const mutedCount = findings.filter(isMutedFinding).length;
  const currentKeys = new Set(findings.map(keyOf));
  const prevKeys = ctx.previousPayload ? new Set(payloadFindings(ctx.previousPayload).map(keyOf)) : null;
  const newCount = prevKeys ? [...currentKeys].filter((k) => !prevKeys.has(k)).length : null;
  const persistingCount = prevKeys ? [...currentKeys].filter((k) => prevKeys.has(k)).length : null;
  const resolvedCount = prevKeys ? [...prevKeys].filter((k) => !currentKeys.has(k)).length : null;
  const generatedAt = p?.generatedAt
    ? String(p.generatedAt)
    : row?.generated_at
      ? new Date(row.generated_at).toISOString()
      : null;
  const generatedMs = generatedAt ? Date.parse(generatedAt) : NaN;
  // 有结果行却说不出生成时间：按陈旧处理，宁可不推也不把年龄不明的结论当今天的事
  const stale = row
    ? !Number.isFinite(generatedMs) || now.getTime() - generatedMs > STALE_DAYS * 86_400_000
    : false;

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
    stale,
    unevidencedHighCount,
    prismScore,
    loadFailed,
    agendaKey: (() => {
      const fk = roomFindingsKey(spec.room, findings);
      if (fk) return `manual:fk.${spec.room}.${fk}`;
      return row?.id ? `manual:${String(row.id)}` : null;
    })(),
    newCount,
    persistingCount,
    resolvedCount,
    mutedCount,
  };
}

export async function getRoomsPulse(
  db: DatabaseAdapter,
  workspaceId: string | null,
  opts: { now?: Date } = {},
): Promise<RoomsPulseResult> {
  const now = opts.now ?? new Date();
  const { weekStart } = planningPeriod(now.toISOString());
  const failedSources: PulseSource[] = [];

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
  } catch {
    failedSources.push('prisms');
  }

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
            LIMIT 2`,
          [workspaceId],
        );
        // 第二行是上一版结果，用来区分"新 / 持续 / 已消失"（G-F2）
        return { row: r.rows[0] ?? null, prev: r.rows[1] ?? null, failed: false };
      } catch {
        return { row: null, prev: null, failed: true };
      }
    }),
  );

  // 3. 本周规划台已入项 + 近 14 天已办结项（反向闭环）
  let savedSourceKeys: string[] = [];
  let doneSourceKeys: string[] = [];
  try {
    const ag = await db.query(
      `SELECT source_key, state, week_start::text AS wk
         FROM ceo_planning_items
        WHERE (week_start = $2::date OR (state = 'done' AND week_start >= ($2::date - INTERVAL '14 days')))
          AND ($1::uuid IS NULL OR workspace_id = $1::uuid)`,
      [workspaceId, weekStart],
    );
    const savedSet = new Set<string>();
    const doneSet = new Set<string>();
    for (const r of ag.rows as any[]) {
      const k = String(r.source_key);
      if (r.wk == null || String(r.wk).slice(0, 10) === weekStart) savedSet.add(k);
      if (r.state === 'done') doneSet.add(k);
    }
    savedSourceKeys = [...savedSet];
    doneSourceKeys = [...doneSet];
  } catch {
    failedSources.push('planning');
  }

  // 4. finding 用户状态（知道了 / 暂时别提）：只在有工作区时读，严格按工作区
  const muted = new Set<string>();
  if (workspaceId) {
    try {
      for (const st of await listFindingStates(db, workspaceId, { now })) if (isMuted(st, now)) muted.add(st.findingKey);
    } catch {
      failedSources.push('states');
    }
  }

  const rooms = {} as Record<RoomId, RoomPulseItem>;
  FLAGSHIP_ROOM_SPECS.forEach((spec, idx) => {
    const { row, prev, failed } = latestRows[idx];
    rooms[spec.room] = extractRoomPulse(spec, row, prismByKey[spec.prismKey] ?? null, failed, now, {
      previousPayload: prev?.payload ?? null,
      muted,
    });
  });

  if (workspaceId) {
    const latest = await db.query(
      `SELECT DISTINCT ON(axis) axis,metadata->'ceoResult' AS result FROM mn_runs
        WHERE module='ceo' AND workspace_id=$1 AND axis=ANY($2::text[]) AND state='succeeded'
        ORDER BY axis,created_at DESC,id DESC`, [workspaceId, FLAGSHIP_ROOM_SPECS.map(s => s.axis)]
    ).catch((): { rows: Array<{ axis: string; result: { reason?: string; message?: string } | null }> } => {
      failedSources.push('runs');
      return { rows: [] };
    });
    for (const spec of FLAGSHIP_ROOM_SPECS) {
      const result = latest.rows.find(r => r.axis === spec.axis)?.result;
      if (result?.reason === 'missing_inputs') rooms[spec.room].inputHint = result.message;
    }
  }

  return {
    generatedAt: now.toISOString(),
    weekStart,
    plannedCount: savedSourceKeys.length,
    savedSourceKeys,
    doneSourceKeys,
    prismComputedAt: prismRow?.computed_at ? new Date(prismRow.computed_at).toISOString() : null,
    rooms,
    failedSources,
    priorityRoom: pickPriorityRoom({ rooms, doneSourceKeys })?.room ?? null,
  };
}
