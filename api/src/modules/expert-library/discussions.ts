// 专家频道「研讨」读取：只返回发起时记录了本工作区的辩论。
// 旧辩论记录没有工作区归属，不出现在这里，仍可在原辩论页查看。
import type { DebateResult } from './types.js';

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

export type Discussion = {
  id: string;
  topic: string;
  createdAt: string;
  /** 回看时给出的结论成立度：5 成立、3 部分成立、1 不成立；null 表示还没回看。不同于原辩论页的星级评分。 */
  review: number | null;
  reviewedAt: string | null;
  participants: Array<{ expertId: string; expertName: string; position: string }>;
  consensus: string[];
  disagreements: string[];
  finalVerdict: string;
  challenges: Array<{ from: string; to: string; content: string }>;
};

export const reviewScores = [5, 3, 1] as const;

const clip = (text: unknown, max: number) => {
  const value = typeof text === 'string' ? text.trim() : '';
  return value.length > max ? value.slice(0, max - 1) + '…' : value;
};
const texts = (list: unknown, max: number) =>
  Array.isArray(list) ? list.map(item => clip(item, max)).filter(Boolean) : [];

export function toDiscussion(row: any): Discussion {
  const raw = row.output_sections;
  const result: Partial<DebateResult> = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {});
  const participants = (Array.isArray(result.participantSummary) ? result.participantSummary : [])
    .filter(p => p && typeof p.expertName === 'string' && p.expertName)
    .map(p => ({ expertId: String(p.expertId ?? ''), expertName: p.expertName, position: clip(p.position, 400) }));
  const names = new Map(participants.map(p => [p.expertId, p.expertName]));
  const challenges = (Array.isArray(result.rounds) ? result.rounds : [])
    .filter(round => round?.phase === 'cross_examination')
    .flatMap(round => Array.isArray(round.opinions) ? round.opinions : [])
    .filter(o => o && typeof o.content === 'string' && o.content.trim() && o.expertName)
    .map(o => ({ from: o.expertName, to: names.get(o.targetExpertId ?? '') ?? '', content: clip(o.content, 600) }))
    .slice(0, 8);
  return {
    id: row.id,
    topic: clip(row.topic || result.topic, 500),
    createdAt: new Date(row.created_at).toISOString(),
    review: (reviewScores as readonly number[]).includes(Number(row.review)) ? Number(row.review) : null,
    reviewedAt: row.review != null && row.reviewed_at ? new Date(row.reviewed_at).toISOString() : null,
    participants,
    consensus: texts(result.consensus, 300).slice(0, 6),
    disagreements: texts(result.disagreements, 300).slice(0, 6),
    finalVerdict: clip(result.finalVerdict, 1200),
    challenges,
  };
}

export async function listWorkspaceDiscussions(db: Db, workspaceId: string, limit = 20): Promise<Discussion[]> {
  const { rows } = await db.query(
    `SELECT id, input_summary AS topic, output_sections, created_at,
            params->>'review' AS review, params->>'reviewedAt' AS reviewed_at
       FROM expert_invocations
      WHERE task_type = 'debate' AND params->>'workspaceId' = $1
        AND (is_hidden IS NULL OR is_hidden = false)
      ORDER BY created_at DESC
      LIMIT $2`,
    [workspaceId, Math.min(Math.max(Math.trunc(limit) || 20, 1), 50)],
  );
  return rows.map(toDiscussion);
}

/**
 * 写入回看结论。与原辩论页的星级评分（user_rating）分开，记在 params 里。
 * 记录不属于该工作区时返回 null。
 */
export async function reviewWorkspaceDiscussion(db: Db, workspaceId: string, id: string, score: number) {
  const { rows } = await db.query(
    `UPDATE expert_invocations
        SET params = COALESCE(params, '{}'::jsonb)
                     || jsonb_build_object('review', $1::int, 'reviewedAt', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
      WHERE id::text = $2 AND task_type = 'debate' AND params->>'workspaceId' = $3
      RETURNING expert_id, params`,
    [score, id, workspaceId],
  );
  if (!rows.length) return null;
  const params = typeof rows[0].params === 'string' ? JSON.parse(rows[0].params) : (rows[0].params || {});
  const expertIds: string[] = Array.isArray(params.expertIds) && params.expertIds.length
    ? params.expertIds : [rows[0].expert_id];
  return { expertIds, reviewedAt: new Date(params.reviewedAt).toISOString() };
}
