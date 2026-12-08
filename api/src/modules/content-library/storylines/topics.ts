import type { StorylineMember } from './engine.js';
import type { StorylineQueryClient } from './repository.js';

export type TopicAssignment = 'rule' | 'manual';

export async function assignStorylineTopic(
  db: StorylineQueryClient, workspaceId: string, storylineId: string, topicId: string | null, assignment: TopicAssignment,
) {
  const result = await db.query(`UPDATE content_storylines SET topic_id=$3,topic_assignment=$4
    WHERE workspace_id=$1 AND id=$2 AND ($4='manual' OR topic_assignment<>'manual')
      AND (topic_id,topic_assignment) IS DISTINCT FROM ($3::uuid,$4::text)
    RETURNING id`,[workspaceId,storylineId,topicId,assignment]);
  return result.rows.length > 0;
}

export interface StorylineEvidence {
  id: string;
  topicId: string | null;
  topicAssignment: TopicAssignment;
  members: StorylineMember[];
}

export async function readStorylineEvidence(
  db: StorylineQueryClient, workspaceId: string, storylineId: string,
): Promise<StorylineEvidence | undefined> {
  const result = await db.query(`WITH RECURSIVE line AS (
      SELECT id,topic_id,topic_assignment FROM content_storylines WHERE workspace_id=$1 AND id=$2
    ), topics AS (
      SELECT n.id,n.state,n.merged_into FROM kernel_registry_entries n JOIN line ON n.id=line.topic_id
        WHERE n.kind='topic' AND (n.workspace_id=$1 OR n.workspace_id IN (SELECT id FROM _shared_workspace_ids))
      UNION
      SELECT n.id,n.state,n.merged_into FROM kernel_registry_entries n JOIN topics t ON n.id=t.merged_into
        WHERE t.state='merged' AND n.kind='topic' AND (n.workspace_id=$1 OR n.workspace_id IN (SELECT id FROM _shared_workspace_ids))
    ) SELECT line.id,line.topic_assignment AS "topicAssignment",
      (SELECT id FROM topics WHERE state='confirmed') AS "topicId",
      COALESCE((SELECT jsonb_agg(jsonb_build_object('sourceKind',m.source_kind,'sourceId',m.source_id,
        'role',m.role,'decisionId',m.decision_id,'at',m.at,'event',m.event,'pinned',m.pinned) ORDER BY m.ordinal,m.id)
        FROM content_storyline_members m WHERE m.workspace_id=$1 AND m.storyline_id=line.id),'[]'::jsonb) AS members
    FROM line`,[workspaceId,storylineId]);
  return result.rows[0] as StorylineEvidence | undefined;
}
