// Boardroom · 关切写入（G-B4）
// raised_count 由模型写入、每次运行直插一行 → 同一件事提三次就有三行 1 次。
// 这里把「同一董事的同一件事」归一化成一个 topic_key，写入时累加而不是新增。

import type { CeoEngineDeps } from '../../types.js';

/** topic_key 归一化后的最大长度（超出部分丢弃，避免长句尾巴不同而分裂） */
export const TOPIC_KEY_MAX = 30;

/**
 * 自由文本 → 可归并的键：去掉所有空白、标点与符号，转小写，按码点截断。
 * 无法归一化（空串/纯标点）时返回 null —— 调用方退回单行插入，不做假归并。
 */
export function normalizeTopicKey(topic: string): string | null {
  const key = String(topic ?? '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '');
  if (key.length === 0) return null;
  return [...key].slice(0, TOPIC_KEY_MAX).join('');
}

export interface ConcernWrite {
  workspaceId: string | null;
  directorId: string;
  topic: string;
  /** 模型报告的本次提到次数；累加时取较大值，不重复计入 */
  raisedCount: number;
  sourceMeetingId?: string | null;
}

/**
 * 写入一条关切：有 topic_key 时按 (workspace, director, topic_key) 累加，
 * 没有时退回单行插入（历史行与无法归一化的主题都不假装归并）。
 *
 * raised_at 取 LEAST（保留最早提出时间），raised_count 累加，
 * source_meeting_id 与 status 保留原行（已有的回应状态不被新一次提及覆盖）。
 */
export async function upsertConcern(
  deps: CeoEngineDeps,
  input: ConcernWrite,
): Promise<{ id: string }> {
  // 表列是 NOT NULL；为空时明确失败，不写孤儿行
  if (!input.workspaceId) throw new Error('upsertConcern: workspaceId 缺失');
  const topicKey = normalizeTopicKey(input.topic);
  const count = Number.isFinite(input.raisedCount) && input.raisedCount > 0 ? Math.trunc(input.raisedCount) : 1;

  if (topicKey === null) {
    const r = await deps.db.query(
      `INSERT INTO ceo_director_concerns
         (director_id, topic, topic_key, status, raised_count, source_meeting_id, workspace_id)
       VALUES ($1::uuid, $2, NULL, 'pending', $3, $4::uuid, $5::uuid)
       RETURNING id::text`,
      [input.directorId, input.topic, count, input.sourceMeetingId ?? null, input.workspaceId],
    );
    return { id: String(r.rows[0]?.id ?? '') };
  }

  const r = await deps.db.query(
    `INSERT INTO ceo_director_concerns
       (director_id, topic, topic_key, status, raised_count, source_meeting_id, workspace_id)
     VALUES ($1::uuid, $2, $3, 'pending', $4, $5::uuid, $6::uuid)
     ON CONFLICT (workspace_id, director_id, topic_key) WHERE topic_key IS NOT NULL
     DO UPDATE SET
       raised_count = ceo_director_concerns.raised_count + EXCLUDED.raised_count,
       raised_at = LEAST(ceo_director_concerns.raised_at, EXCLUDED.raised_at),
       source_meeting_id = COALESCE(ceo_director_concerns.source_meeting_id, EXCLUDED.source_meeting_id)
     RETURNING id::text`,
    [input.directorId, input.topic, topicKey, count, input.sourceMeetingId ?? null, input.workspaceId],
  );
  return { id: String(r.rows[0]?.id ?? '') };
}