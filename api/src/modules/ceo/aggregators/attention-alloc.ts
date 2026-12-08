// 派生：从 mn_scope_members + 会议时长 + 战略主线，按周聚合项目的时间分配
//
// 写入 ceo_attention_alloc，source='aggregated'，project_id = scope（workspace 由 trg_ws_inherit 从 scope 继承）。
// 分周依据会议业务日期 v_mn_meeting.meeting_date（悉尼日历周一为周起点）；
// 分类优先对照当前工作区活跃的 ceo_strategic_lines（scope_id 匹配或关键词匹配），无战略线时回退标题关键词粗分：
//   - 「救火 / 排查 / 紧急 / 事故」→ firefighting
//   - 命中 active main 战略线（或「续约 / 战略 / 主线 / 主框架 / 主方案」）→ main
//   - 命中 active branch 战略线 → branch
//   - 其余：在 ceo_attention_alloc 仍落 branch（保持表约束兼容），在 Compass 时间饼里单独算「未归入主线」。
// 会议无时长时按 60 分钟估算。不走 LLM；派生计算，可重复重跑。

import type { CeoEngineDeps } from '../types.js';
import { planningDay } from '../planning/calendar.js';

interface MeetingRow {
  id: string;
  title: string;
  duration_min: number | string | null;
  meeting_date: string | Date | null;
}

export interface ActiveStrategicLineRef {
  id: string;
  scope_id: string | null;
  name: string;
  kind: 'main' | 'branch' | 'drift' | string;
}

const DEFAULT_DURATION_MIN = 60;
const FIREFIGHTING_RE = /救火|排查|紧急|事故|故障|抢修/;
const MAIN_FALLBACK_RE = /续约|战略|主线|主框架|主方案/;

const GENERIC_NGRAMS = new Set([
  '项目推进', '方案讨论', '会议纪要', '业务合作', '技术对齐', '模式选型',
  '管理迭代', '运营落地', '需求对齐', '推进路径', '机制落地', '服务输出',
]);

/** 提取战略线名称中的有效匹配片段（标点切分片段 + ≥4字中文关键短语，过滤泛词） */
export function extractLineKeywords(name: string): string[] {
  const clean = name.trim();
  if (!clean) return [];
  const parts = clean
    .split(/[·×\-\s/|｜、，,（）()：:与和及]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length >= 2);
  const full = clean.toLowerCase();
  return [...new Set([full, ...parts])];
}

function hasFourCharCjkOverlap(linePart: string, target: string): boolean {
  const cjk = linePart.replace(/[^\u4e00-\u9fa5a-z0-9]/g, '');
  if (cjk.length < 4 || target.length < 4) return false;
  for (let i = 0; i <= cjk.length - 4; i++) {
    const gram = cjk.slice(i, i + 4);
    if (GENERIC_NGRAMS.has(gram)) continue;
    if (target.includes(gram)) return true;
  }
  return false;
}

function lineMatchesMeeting(
  line: ActiveStrategicLineRef,
  titleLower: string,
  scopeIds: string[],
  scopeNamesLower: string[],
): boolean {
  if (line.scope_id && scopeIds.includes(line.scope_id)) return true;
  const lineNameLower = line.name.trim().toLowerCase();
  if (!lineNameLower) return false;
  const haystack = [titleLower, ...scopeNamesLower].join(' ');
  // 1. 完整名称直接命中标题或项目名
  if (haystack.includes(lineNameLower) || scopeNamesLower.some((s) => lineNameLower.includes(s) && s.length >= 2)) {
    return true;
  }
  // 2. 标点切分关键词命中（≥3 字片段命中 1 个，或 ≥2 字片段命中 2 个）
  const keywords = extractLineKeywords(line.name).filter((k) => k !== lineNameLower);
  const strongHits = keywords.filter((k) => k.length >= 3 && haystack.includes(k));
  if (strongHits.length >= 1) return true;
  const hits = keywords.filter((k) => haystack.includes(k));
  if (hits.length >= 2) return true;
  // 3. 长中文短语 4 字精确重叠（如「江苏银行」「资产盘活」「候鸟项目」）
  const allParts = extractLineKeywords(line.name);
  return allParts.some((k) => k.length >= 4 && hasFourCharCjkOverlap(k, haystack));
}

/**
 * 将一场会议对照活跃战略线归类：main / branch / firefighting / unmapped。
 * 供 attention-alloc 聚合与 Compass 时间饼共用，保证两处口径一致。
 */
export function classifyMeetingAgainstLines(
  input: { title: string; scopeIds?: string[]; scopeNames?: string[] },
  activeLines: ActiveStrategicLineRef[],
): 'main' | 'branch' | 'firefighting' | 'unmapped' {
  const title = input.title ?? '';
  if (FIREFIGHTING_RE.test(title)) return 'firefighting';

  const titleLower = title.toLowerCase();
  const scopeIds = input.scopeIds ?? [];
  const scopeNamesLower = (input.scopeNames ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean);

  const mains = activeLines.filter((l) => l.kind === 'main');
  if (mains.some((l) => lineMatchesMeeting(l, titleLower, scopeIds, scopeNamesLower))) {
    return 'main';
  }
  const branches = activeLines.filter((l) => l.kind === 'branch');
  if (branches.some((l) => lineMatchesMeeting(l, titleLower, scopeIds, scopeNamesLower))) {
    return 'branch';
  }
  return 'unmapped';
}

function classifyLegacy(title: string): 'main' | 'branch' | 'firefighting' {
  if (MAIN_FALLBACK_RE.test(title)) return 'main';
  if (FIREFIGHTING_RE.test(title)) return 'firefighting';
  return 'branch';
}

/** 悉尼日历日所在周的周一（YYYY-MM-DD） */
function weekStartOf(value: string | Date): string {
  const day = planningDay(value);
  if (!day) return '';
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export async function aggregateAttentionAlloc(
  deps: CeoEngineDeps,
  scopeId: string,
): Promise<{ inserted: number; weeks: number }> {
  const r = await deps.db.query(
    `SELECT m.id::text AS id,
            COALESCE(NULLIF(trim(m.title), ''), '未命名会议') AS title,
            CASE WHEN a.metadata->>'duration_min' ~ '^-?\\d+(\\.\\d+)?$'
                 THEN (a.metadata->>'duration_min')::numeric END AS duration_min,
            m.meeting_date
       FROM mn_scope_members sm
       JOIN v_mn_meeting m ON m.id::text = sm.meeting_id::text
       LEFT JOIN assets a ON a.id::text = m.id::text
      WHERE sm.scope_id::text = $1::text
        AND m.meeting_date > NOW() - INTERVAL '120 days'
      ORDER BY m.meeting_date DESC`,
    [scopeId],
  );

  const rows = r.rows as MeetingRow[];
  // 先删除该 scope 下 source='aggregated' 的旧行（避免重复；会议移出 scope 后也能清掉）
  await deps.db.query(
    `DELETE FROM ceo_attention_alloc WHERE scope_id = $1::uuid AND source = 'aggregated'`,
    [scopeId],
  );
  if (rows.length === 0) return { inserted: 0, weeks: 0 };

  // 尝试读取该 scope 所属工作区的活跃战略线 + scope 名称（查不到时平滑退回标题关键词粗分）
  let scopeName = '';
  let activeLines: ActiveStrategicLineRef[] = [];
  try {
    const [scopeRes, linesRes] = await Promise.all([
      deps.db.query(`SELECT name, workspace_id::text AS workspace_id FROM mn_scopes WHERE id = $1::uuid LIMIT 1`, [scopeId]),
      deps.db.query(
        `SELECT id::text, scope_id::text, name, kind
           FROM ceo_strategic_lines
          WHERE status = 'active'
            AND workspace_id = (SELECT workspace_id FROM mn_scopes WHERE id = $1::uuid LIMIT 1)`,
        [scopeId],
      ),
    ]);
    scopeName = String(scopeRes.rows[0]?.name ?? '');
    activeLines = (linesRes.rows ?? []) as ActiveStrategicLineRef[];
  } catch {
    activeLines = [];
  }

  const buckets = new Map<string, Map<string, number>>(); // week → kind → hours
  for (const m of rows) {
    if (!m.meeting_date) continue;
    const week = weekStartOf(m.meeting_date);
    if (!week) continue;
    let kind: 'main' | 'branch' | 'firefighting';
    if (activeLines.length > 0) {
      const matched = classifyMeetingAgainstLines(
        { title: m.title, scopeIds: [scopeId], scopeNames: scopeName ? [scopeName] : [] },
        activeLines,
      );
      kind = matched === 'unmapped' ? (MAIN_FALLBACK_RE.test(m.title) ? 'main' : 'branch') : matched;
    } else {
      kind = classifyLegacy(m.title);
    }
    const minutes = m.duration_min == null ? DEFAULT_DURATION_MIN : Number(m.duration_min);
    const k = buckets.get(week) ?? new Map<string, number>();
    k.set(kind, (k.get(kind) ?? 0) + (Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_DURATION_MIN) / 60);
    buckets.set(week, k);
  }

  let inserted = 0;
  for (const [week, kinds] of buckets) {
    for (const [kind, hours] of kinds) {
      await deps.db.query(
        `INSERT INTO ceo_attention_alloc (scope_id, project_id, week_start, hours, kind, source)
         VALUES ($1::uuid, $1::uuid, $2::date, $3, $4, 'aggregated')`,
        [scopeId, week, Number(hours.toFixed(2)), kind],
      );
      inserted++;
    }
  }
  return { inserted, weeks: buckets.size };
}

/** 刷新所有近 120 天有会议的项目 scope（调度器每日调用 + 主线维护后触发） */
export async function refreshAttentionForActiveScopes(
  deps: CeoEngineDeps,
  workspaceId: string | null = null,
): Promise<{ scopes: number; inserted: number; failed: number }> {
  const s = await deps.db.query(
    `SELECT DISTINCT s.id::text AS id
       FROM mn_scopes s
       JOIN mn_scope_members sm ON sm.scope_id = s.id
       JOIN v_mn_meeting m ON m.id::text = sm.meeting_id::text
      WHERE s.kind = 'project' AND ($1::uuid IS NULL OR s.workspace_id = $1::uuid)
        AND m.meeting_date > NOW() - INTERVAL '120 days'`,
    [workspaceId],
  );
  let inserted = 0;
  let failed = 0;
  for (const row of s.rows as Array<{ id: string }>) {
    try {
      inserted += (await aggregateAttentionAlloc(deps, row.id)).inserted;
    } catch (err) {
      failed++;
      console.warn('[ceo/attention] scope 聚合失败', row.id, (err as Error)?.message ?? err);
    }
  }
  return { scopes: s.rows.length, inserted, failed };
}
