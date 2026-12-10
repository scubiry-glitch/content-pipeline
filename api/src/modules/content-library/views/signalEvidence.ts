import type { StorylineQueryClient } from '../storylines/repository.js';
import { SIGNAL_SOURCE, type SignalType } from '../storylines/signals.js';

export interface SignalEvidenceRow {
  meetingId: string;
  meetingTitle: string;
  at: string | null;
  /** 正文（各正文列按先后拼接，空列跳过） */
  text: string;
  /** 来源行原样，供分析/展示按子类型取字段 */
  raw: Record<string, unknown>;
}

/**
 * 读一条会议信号的正文与来源会议。信号表没有 workspace_id，工作区隔离一律经会议（v_mn_meeting）。
 * 可撤销的信号只返回 node_status='active' 的行；表名与列名来自封闭清单，id 与工作区走参数。
 */
export async function loadSignalEvidence(
  db: StorylineQueryClient,
  ws: string,
  type: SignalType,
  id: string,
): Promise<SignalEvidenceRow | undefined> {
  const source = SIGNAL_SOURCE[type];
  const sql = `SELECT m.id::text AS "meetingId", m.title AS "meetingTitle",
      to_char(m.meeting_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
      concat_ws(E'\\n', ${source.text.map((col) => `nullif(left(x.${col},2000),'')`).join(', ')}) AS text,
      to_jsonb(x) AS raw
    FROM ${source.table} x JOIN v_mn_meeting m ON m.workspace_id=$1 AND m.id::text=x.${source.meeting}::text
    WHERE x.id::text=$2${source.lifecycle ? " AND x.node_status='active'" : ''}`;
  return (await db.query(sql, [ws, id])).rows[0];
}
