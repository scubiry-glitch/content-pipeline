-- ADR-006 P4.4 回滚：把 App 2 故事线的兼容字段同步回 mn_topic_lineage，然后恢复旧读写（代码 revert）。
-- 先停 App 2 写入（停服或关闭议题谱系计算），在本地开发库执行；需要用户确认后才可用于其他环境。
-- 人工命名、pinned、文档成员只存在于新表，回滚后不会丢失（新表保留）。
BEGIN;
LOCK TABLE mn_topic_lineage IN EXCLUSIVE MODE;

-- 1. 原 UUID 的行：覆盖兼容字段（链只取会议成员，按 ordinal）。
UPDATE mn_topic_lineage l
   SET topic = v.topic, birth_meeting_id = v.birth_meeting_id, health_state = v.health_state,
       last_active_at = v.last_active_at, lineage_chain = v.lineage_chain, mention_count = v.mention_count,
       updated_at = v.updated_at
  FROM v_content_storyline_lineage v
 WHERE v.id = l.id;

-- 2. 切换后新增的故事线：插回旧表。旧表唯一键不含工作区，同 (scope, topic) 已存在时跳过并列出。
INSERT INTO mn_topic_lineage (id, scope_id, topic, birth_meeting_id, health_state, last_active_at,
                              lineage_chain, mention_count, created_at, updated_at)
SELECT v.id, v.scope_id, v.topic, v.birth_meeting_id, v.health_state, v.last_active_at,
       v.lineage_chain, v.mention_count, v.created_at, v.updated_at
  FROM v_content_storyline_lineage v
 WHERE NOT EXISTS (SELECT 1 FROM mn_topic_lineage l WHERE l.id = v.id)
ON CONFLICT DO NOTHING;

SELECT v.id, v.workspace_id, v.scope_id, v.topic AS skipped_due_to_cross_workspace_collision
  FROM v_content_storyline_lineage v
 WHERE NOT EXISTS (SELECT 1 FROM mn_topic_lineage l WHERE l.id = v.id);
COMMIT;
