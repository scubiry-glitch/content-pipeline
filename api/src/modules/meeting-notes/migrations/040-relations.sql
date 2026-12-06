-- Meeting Notes Module · 040 — 关系表 mn_relations · ADR-005 §5.2 / G1.1
--
-- 单场内（L1）、跨会议（L2）、规则（L3）关系统一存这一张表。节点类型多态
-- （'mn.decision' / 'ce.entity' / 'ceo.strategic_line' …），无法加外键：
-- 靠节点软删除（038 node_status）+ 级联撤回 + 每日完整性检查兜底。
--
-- 唯一键 (src, dst, rel, meeting_id)：meeting_id 可能为 NULL（人工 / 规则边），
-- 普通 UNIQUE 约束对 NULL 不生效，这里用 COALESCE 表达式唯一索引；
-- 写入时 ON CONFLICT 需带同样的表达式。
--
-- 幂等：CREATE TABLE / INDEX IF NOT EXISTS。
-- 回滚（手写）：
--   DROP TABLE IF EXISTS mn_relations;

CREATE TABLE IF NOT EXISTS mn_relations (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   UUID NOT NULL,
  src_type       VARCHAR(40) NOT NULL,
  src_id         UUID NOT NULL,
  dst_type       VARCHAR(40) NOT NULL,
  dst_id         UUID NOT NULL,
  rel            VARCHAR(40) NOT NULL,
  layer          CHAR(2) NOT NULL CHECK (layer IN ('L1','L2','L3')),
  meeting_id     UUID,
  meeting_date   TIMESTAMPTZ,
  evidence       JSONB NOT NULL DEFAULT '[]'::jsonb,
  attrs          JSONB NOT NULL DEFAULT '{}'::jsonb,
  confidence     NUMERIC(3,2),
  created_by     VARCHAR(8) NOT NULL CHECK (created_by IN ('llm','rule','human')),
  status         VARCHAR(12) NOT NULL DEFAULT 'active'
                 CHECK (status IN ('proposed','active','rejected','retracted')),
  run_id         UUID,
  prompt_version VARCHAR(40),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_mn_relations_key
  ON mn_relations (src_type, src_id, dst_type, dst_id, rel, (COALESCE(meeting_id, '00000000-0000-0000-0000-000000000000'::uuid)));
CREATE INDEX IF NOT EXISTS idx_mn_relations_dst ON mn_relations (dst_type, dst_id, status);
CREATE INDEX IF NOT EXISTS idx_mn_relations_src ON mn_relations (src_type, src_id);
CREATE INDEX IF NOT EXISTS idx_mn_relations_ws_date ON mn_relations (workspace_id, meeting_date);
CREATE INDEX IF NOT EXISTS idx_mn_relations_rel_status ON mn_relations (rel, status);
CREATE INDEX IF NOT EXISTS idx_mn_relations_meeting_layer ON mn_relations (meeting_id, layer);
