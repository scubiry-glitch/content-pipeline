import type { StorylineQueryClient } from './repository.js';
import type { RoutingCandidate } from './ruleRouting.js';
import { SIGNAL_SOURCE, type SignalType } from './signals.js';

type Resolve = (explicit:string[], text:string, project?:string) =>
  Pick<RoutingCandidate, 'subjects' | 'identity' | 'routeHints'>;

// 旧库各表的节点字段不齐。列名固定，不能将数据库返回的标识符拼入 SQL。
export function nodeVisibility(columns: readonly string[] = []) {
  return [
    columns.includes('workspace_id') && ' AND x.workspace_id=$1',
    columns.includes('confidentiality') && " AND x.confidentiality IN ('public','internal')",
    columns.includes('retracted_at') && ' AND x.retracted_at IS NULL',
  ].filter(Boolean).join('');
}

/** 正文列截断：标题 200 字，摘要合计 1000 字。 */
const TITLE_MAX = 200;
const SUMMARY_MAX = 1000;

/**
 * 从一张会议信号表加载故事线候选（一种信号类型一次查询）。
 * - 工作区隔离经会议。已迁移的节点还需按自身工作区、保密等级和撤回状态过滤。
 * - 日期取会议日期；找不到会议或会议没有日期的信号不进候选——放不上时间线的证据没有意义。
 * - 分组 = 信号自身分组 ∪ 会议分组，只认 kind 为 project / client 的分组（旧主题容器不算）。
 * - 主体与会议问题同一条路：正文、会议名、分组名一起做已确认名称 / 别名的子串匹配。
 * - 置顶沿用讨论的规则：已在线上被置顶的成员不会被后续重算降级。
 */
export async function loadSignalCandidates(
  db: StorylineQueryClient,
  workspaceId: string,
  scopeId: string | null,
  signalType: SignalType,
  resolve: Resolve,
  columns?: readonly string[],
): Promise<RoutingCandidate[]> {
  const source = SIGNAL_SOURCE[signalType];
  const textSelect = source.text.map((col, i) => `left(x.${col},2000) AS t${i + 1}`).join(', ');
  // Resolve the scope set once per meeting. A node may also carry a scope
  // directly. The union must not count that project twice.
  const extra = source.scope ? `s.id::text=x.${source.scope}::text OR ` : '';
  const inScope = source.scope ? `x.${source.scope}=$2::uuid OR ` : '';
  const sql = `WITH membership AS (
      SELECT sm.meeting_id::text AS mid, array_agg(sm.scope_id) AS ids
      FROM mn_scope_members sm WHERE sm.workspace_id=$1 GROUP BY sm.meeting_id
    )
    SELECT x.id::text AS id, ${textSelect}, m.title AS meeting,m.id::text AS meeting_id,
      ${columns?.includes('anchor_turns') ? 'x.anchor_turns' : 'NULL'} AS anchors, grouped.*,
      to_char(m.meeting_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
      EXISTS (SELECT 1 FROM content_storyline_members pm JOIN content_storylines ps
        ON ps.workspace_id=pm.workspace_id AND ps.id=pm.storyline_id
        WHERE pm.workspace_id=$1 AND pm.source_kind='meeting_signal' AND pm.source_id=x.id::text AND pm.pinned
          AND ps.merged_into IS NULL AND ps.scope_id IS NOT DISTINCT FROM $2::uuid) AS pinned
    FROM ${source.table} x JOIN v_mn_meeting m ON m.workspace_id=$1 AND m.id::text=x.${source.meeting}::text
    LEFT JOIN membership b ON b.mid=m.id::text
    CROSS JOIN LATERAL (
      SELECT count(*) FILTER (WHERE s.kind='project')>1 AS project_conflict,
        CASE WHEN count(*) FILTER (WHERE s.kind='project')=1 THEN min(s.id::text) FILTER (WHERE s.kind='project') END AS project,
        CASE WHEN count(*) FILTER (WHERE s.kind='project')=1 THEN min(s.name) FILTER (WHERE s.kind='project') END AS project_name,
        array_agg(s.id::text ORDER BY s.id::text) AS scope_ids, array_agg(s.name ORDER BY s.name) AS scopes
      FROM mn_scopes s WHERE s.workspace_id=$1 AND s.kind IN ('project','client')
        AND (${extra}s.id=ANY(b.ids))
    ) grouped
    JOIN assets a ON a.workspace_id=$1 AND a.id=m.id::text AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
      AND a.confidentiality IN ('internal','public') AND a.metadata->>'archived' IS DISTINCT FROM 'true'
    WHERE ($2::uuid IS NULL OR ${inScope}$2::uuid=ANY(b.ids))${nodeVisibility(columns)}${source.lifecycle ? " AND x.node_status='active'" : ''}${source.valid ? ` AND ${source.valid}` : ''}
    ORDER BY x.id::text`;
  const rows = await db.query(sql, [workspaceId, scopeId]);
  const out: RoutingCandidate[] = [];
  for (const row of rows.rows) {
    if (typeof row.id !== 'string' || typeof row.at !== 'string' || !row.at) continue;
    const texts = source.text.map((_, i) => {
      const value = row[`t${i + 1}`];
      return typeof value === 'string' ? value.trim() : '';
    });
    const first = texts.findIndex((text) => text);
    if (first < 0) continue;
    const title = texts[first].slice(0, TITLE_MAX);
    const summary = texts.filter((_, i) => i !== first && texts[i]).join('\n').slice(0, SUMMARY_MAX);
    const strings = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
    const signalTurn = Array.isArray(row.anchors) && row.anchors.find((n: number) => Number.isSafeInteger(n) && n > 0);
    out.push({
      ...(signalTurn ? { signalTurn } : {}),
      kind: 'meeting_signal', signalType, id: row.id,
      ...(row.meeting_id ? {meetingId:row.meeting_id, ...(row.project_conflict ? {projectConflict:true} : {}), project:row.project ?? undefined, projectName:row.project_name ?? undefined} : {}), title, summary, at: row.at, pinned: row.pinned === true,
      scopeIds: strings(row.scope_ids),
      ...resolve([], [title, summary, typeof row.meeting === 'string' ? row.meeting : '', ...strings(row.scopes)].join('\n'), row.project_conflict ? undefined : row.project),
    });
  }
  return out;
}
