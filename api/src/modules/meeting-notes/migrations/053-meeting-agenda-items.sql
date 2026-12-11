-- 053 · 会议议程项、事实、立场（ADR-007 G6.1）
--
-- staged Stage 1（stage1@v3）抽出「议程项」（会上讨论的事情），节点经 mn_agenda_members 挂靠；
-- 事实（claims）此前在 Stage 1.5 被跳过不落库，各方立场（stances）是新节点类型。
-- 三类数据都按会议整体替换（重跑时先删本场 source='staged' 的行再写），不走 NodeIdentityWriter。
-- 成员关系不进 mn_relations：不是需要复核的语义边，也不应触发 relation.changed 传播。

CREATE TABLE IF NOT EXISTS mn_agenda_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_id uuid NOT NULL,
  workspace_id uuid,
  ord integer NOT NULL,
  title text NOT NULL,
  anchor_turns integer[] NOT NULL DEFAULT '{}',
  quote text,
  source text NOT NULL DEFAULT 'staged',
  run_id uuid,
  prompt_version text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mn_agenda_items_meeting ON mn_agenda_items (meeting_id, ord);

CREATE TABLE IF NOT EXISTS mn_agenda_members (
  agenda_item_id uuid NOT NULL REFERENCES mn_agenda_items(id) ON DELETE CASCADE,
  node_type text NOT NULL CHECK (node_type IN ('decision','commitment','assumption','question','risk','claim','stance')),
  node_id uuid NOT NULL,
  PRIMARY KEY (agenda_item_id, node_type, node_id)
);
CREATE INDEX IF NOT EXISTS idx_mn_agenda_members_node ON mn_agenda_members (node_type, node_id);

CREATE TABLE IF NOT EXISTS mn_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_id uuid NOT NULL,
  workspace_id uuid,
  text text NOT NULL,
  speaker_person_id uuid,
  speaker_raw_name text,
  anchor_turns integer[] NOT NULL DEFAULT '{}',
  quote text,
  source text NOT NULL DEFAULT 'staged',
  run_id uuid,
  prompt_version text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mn_claims_meeting ON mn_claims (meeting_id);

CREATE TABLE IF NOT EXISTS mn_stances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_id uuid NOT NULL,
  workspace_id uuid,
  person_id uuid,
  raw_name text,
  stance text NOT NULL CHECK (stance IN ('support','oppose','concern','conditional','proposal')),
  text text NOT NULL,
  reported boolean NOT NULL DEFAULT false,
  anchor_turns integer[] NOT NULL DEFAULT '{}',
  quote text,
  source text NOT NULL DEFAULT 'staged',
  run_id uuid,
  prompt_version text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mn_stances_meeting ON mn_stances (meeting_id);
