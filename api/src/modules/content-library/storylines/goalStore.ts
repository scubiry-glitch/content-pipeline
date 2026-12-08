// api/src/modules/content-library/storylines/goalStore.ts
// A3.4 故事线目标存储与人工确认防覆盖契约
import type { StorylineQueryClient } from './repository.js';

export interface StorylineGoalRecord {
  workspace_id: string;
  line_key: string;
  goal: string;
  confirmed: boolean;
  source: 'auto' | 'manual';
  updated_by: string | null;
  updated_at: string;
}

export async function readStorylineGoal(
  db: StorylineQueryClient,
  workspaceId: string,
  lineKey: string,
): Promise<StorylineGoalRecord | null> {
  const res = await db.query(
    `SELECT * FROM content_storyline_goals WHERE workspace_id = $1 AND line_key = $2`,
    [workspaceId, lineKey],
  );
  return (res.rows[0] as StorylineGoalRecord) ?? null;
}

/**
 * 写入或更新故事线目标：
 * - 若既有记录已人工确认（confirmed=true），自动流程（source='auto'）绝不覆盖，原样返回既有记录并标 preserved=true。
 * - 人工操作（source='manual'）可随时编辑、确认或取消确认。
 */
export async function upsertStorylineGoal(
  db: StorylineQueryClient,
  workspaceId: string,
  lineKey: string,
  input: { goal: string; source: 'auto' | 'manual'; confirmed?: boolean; updatedBy?: string | null },
): Promise<{ record: StorylineGoalRecord; updated: boolean; preserved: boolean }> {
  const goal = input.goal.trim();
  const confirmed = input.source === 'manual' ? Boolean(input.confirmed ?? true) : false;

  const res = await db.query(
    `INSERT INTO content_storyline_goals (workspace_id, line_key, goal, confirmed, source, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (workspace_id, line_key) DO UPDATE
       SET goal = EXCLUDED.goal,
           confirmed = EXCLUDED.confirmed,
           source = EXCLUDED.source,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()
       WHERE NOT content_storyline_goals.confirmed OR EXCLUDED.source = 'manual'
     RETURNING *`,
    [workspaceId, lineKey, goal, confirmed, input.source, input.updatedBy ?? null],
  );

  if (res.rows[0]) {
    return { record: res.rows[0] as StorylineGoalRecord, updated: true, preserved: false };
  }

  const existing = await readStorylineGoal(db, workspaceId, lineKey);
  if (!existing) {
    throw new Error(`Failed to read preserved storyline goal for ${lineKey}`);
  }
  return { record: existing, updated: false, preserved: true };
}
