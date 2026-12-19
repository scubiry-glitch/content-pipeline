-- Shared subscriptions are evaluated on the base projection, never on their own results.
CREATE TABLE IF NOT EXISTS content_storyline_angle_index (
 workspace_id uuid NOT NULL REFERENCES workspaces(id),
 scope_id uuid,
 angle_id text NOT NULL,
 target_key text NOT NULL,
 create_line boolean NOT NULL,
 definition jsonb NOT NULL,
 actor text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE NULLS NOT DISTINCT (workspace_id, scope_id, angle_id, target_key)
);
ALTER TABLE content_storyline_angle_index ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_storyline_angle_index FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ws_isolation ON content_storyline_angle_index;
CREATE POLICY ws_isolation ON content_storyline_angle_index
 USING(workspace_id::text=current_setting('app.workspace_id',true))
 WITH CHECK(workspace_id::text=current_setting('app.workspace_id',true));
