-- Meeting Notes Module · 036 — 花名册学习闭环 + 合并可审计/可撤销 + mn_merge_people 补漏
--
-- 1) mn_unresolved_mentions 增加：候选、绑定结果、工作区、上下文 → 复核结果能回写成别名
-- 2) mn_name_ignore           ：工作区级「不是人」名单，下次直接跳过
-- 3) mn_people_not_same       ：人工判定「不是同一人」，去重扫描不再推荐
-- 4) mn_people_merge_candidates：离线去重候选（规则 + 可选 LLM 裁决），人工确认后合并
-- 5) mn_merge_log             ：合并前快照，支持撤销
-- 6) mn_merge_people          ：在 031 版本上补 belief_drift / focus_map / tension_moments /
--                               meeting_participants / participantOverrides 的 reassign
--    （旧版本合并时 mn_belief_drift_series 因 ON DELETE CASCADE 被删，其余被置 NULL）

ALTER TABLE mn_unresolved_mentions ADD COLUMN IF NOT EXISTS workspace_id UUID;
ALTER TABLE mn_unresolved_mentions ADD COLUMN IF NOT EXISTS candidates JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE mn_unresolved_mentions ADD COLUMN IF NOT EXISTS match_tier TEXT;
ALTER TABLE mn_unresolved_mentions ADD COLUMN IF NOT EXISTS resolved_person_id UUID;
ALTER TABLE mn_unresolved_mentions ADD COLUMN IF NOT EXISTS resolution TEXT; -- bound | created | ignored
ALTER TABLE mn_unresolved_mentions ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ;
ALTER TABLE mn_unresolved_mentions ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS idx_mn_unresolved_ws_name ON mn_unresolved_mentions(workspace_id, normalized_name);

CREATE TABLE IF NOT EXISTS mn_name_ignore (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    UUID NOT NULL,
  normalized_name TEXT NOT NULL,
  reason          TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, normalized_name)
);

CREATE TABLE IF NOT EXISTS mn_people_not_same (
  person_a     UUID NOT NULL REFERENCES mn_people(id) ON DELETE CASCADE,
  person_b     UUID NOT NULL REFERENCES mn_people(id) ON DELETE CASCADE,
  workspace_id UUID,
  reason       TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (person_a, person_b),
  CHECK (person_a < person_b)
);

CREATE TABLE IF NOT EXISTS mn_people_merge_candidates (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID,
  person_a     UUID NOT NULL REFERENCES mn_people(id) ON DELETE CASCADE,
  person_b     UUID NOT NULL REFERENCES mn_people(id) ON DELETE CASCADE,
  tier         TEXT NOT NULL,
  score        REAL NOT NULL DEFAULT 0,
  evidence     JSONB NOT NULL DEFAULT '{}'::jsonb,
  status       TEXT NOT NULL DEFAULT 'pending', -- pending | merged | rejected
  llm_verdict  TEXT,                            -- same | different | unsure
  llm_reason   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at   TIMESTAMPTZ,
  UNIQUE (person_a, person_b),
  CHECK (person_a < person_b)
);
CREATE INDEX IF NOT EXISTS idx_mn_people_merge_candidates_status ON mn_people_merge_candidates(status, score DESC);

CREATE TABLE IF NOT EXISTS mn_merge_log (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  target_id   UUID NOT NULL,
  source_id   UUID NOT NULL,
  method      TEXT NOT NULL,           -- manual | candidate | history-normalize | ...
  reason      TEXT,
  snapshot    JSONB NOT NULL,          -- 合并前：target/source 行 + 各引用表中指向 source 的整行
  affected    JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  undone_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_mn_merge_log_created ON mn_merge_log(created_at DESC);

CREATE OR REPLACE FUNCTION mn_merge_people(target_id UUID, source_id UUID)
RETURNS TABLE (
  table_name VARCHAR,
  rows_reassigned INT,
  rows_dropped INT
) AS $$
DECLARE
  target_canonical VARCHAR;
  target_aliases TEXT[];
  source_canonical VARCHAR;
  source_aliases TEXT[];
  merged_aliases TEXT[];
  affected INT;
  dropped INT;
BEGIN
  -- 校验：两个 id 不能相同 + 都必须存在
  IF target_id = source_id THEN
    RAISE EXCEPTION 'target_id 和 source_id 不能相同'
      USING ERRCODE = '22023', HINT = 'merge needs two different person ids';
  END IF;

  SELECT canonical_name, aliases INTO target_canonical, target_aliases
    FROM mn_people WHERE id = target_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'target person % not found', target_id USING ERRCODE = '02000';
  END IF;

  SELECT canonical_name, aliases INTO source_canonical, source_aliases
    FROM mn_people WHERE id = source_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'source person % not found', source_id USING ERRCODE = '02000';
  END IF;

  -- 1. 解决 UNIQUE 冲突 - mn_role_trajectory_points (person_id, meeting_id, scope_id)
  DELETE FROM mn_role_trajectory_points
   WHERE person_id = source_id
     AND (meeting_id, COALESCE(scope_id::text, '')) IN (
       SELECT meeting_id, COALESCE(scope_id::text, '')
         FROM mn_role_trajectory_points WHERE person_id = target_id
     );
  GET DIAGNOSTICS dropped = ROW_COUNT;
  -- 然后 reassign 剩下的
  UPDATE mn_role_trajectory_points SET person_id = target_id WHERE person_id = source_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  table_name := 'mn_role_trajectory_points'; rows_reassigned := affected; rows_dropped := dropped;
  RETURN NEXT;

  -- mn_speech_quality (meeting_id, person_id)
  DELETE FROM mn_speech_quality
   WHERE person_id = source_id
     AND meeting_id IN (SELECT meeting_id FROM mn_speech_quality WHERE person_id = target_id);
  GET DIAGNOSTICS dropped = ROW_COUNT;
  UPDATE mn_speech_quality SET person_id = target_id WHERE person_id = source_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  table_name := 'mn_speech_quality'; rows_reassigned := affected; rows_dropped := dropped;
  RETURN NEXT;

  -- mn_silence_signals (meeting_id, person_id, topic_id)
  DELETE FROM mn_silence_signals
   WHERE person_id = source_id
     AND (meeting_id, topic_id) IN (
       SELECT meeting_id, topic_id FROM mn_silence_signals WHERE person_id = target_id
     );
  GET DIAGNOSTICS dropped = ROW_COUNT;
  UPDATE mn_silence_signals SET person_id = target_id WHERE person_id = source_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  table_name := 'mn_silence_signals'; rows_reassigned := affected; rows_dropped := dropped;
  RETURN NEXT;

  -- mn_commitments (no UNIQUE) — 直接 UPDATE
  UPDATE mn_commitments SET person_id = target_id WHERE person_id = source_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  table_name := 'mn_commitments'; rows_reassigned := affected; rows_dropped := 0;
  RETURN NEXT;

  -- 7 张 ON DELETE SET NULL 表（不同列名）
  UPDATE mn_decisions SET proposer_person_id = target_id WHERE proposer_person_id = source_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  table_name := 'mn_decisions'; rows_reassigned := affected; rows_dropped := 0;
  RETURN NEXT;

  UPDATE mn_assumptions SET verifier_person_id = target_id WHERE verifier_person_id = source_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  table_name := 'mn_assumptions'; rows_reassigned := affected; rows_dropped := 0;
  RETURN NEXT;

  UPDATE mn_open_questions SET owner_person_id = target_id WHERE owner_person_id = source_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  table_name := 'mn_open_questions'; rows_reassigned := affected; rows_dropped := 0;
  RETURN NEXT;

  UPDATE mn_judgments SET author_person_id = target_id WHERE author_person_id = source_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  table_name := 'mn_judgments'; rows_reassigned := affected; rows_dropped := 0;
  RETURN NEXT;

  UPDATE mn_mental_model_invocations SET invoked_by_person_id = target_id WHERE invoked_by_person_id = source_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  table_name := 'mn_mental_model_invocations'; rows_reassigned := affected; rows_dropped := 0;
  RETURN NEXT;

  UPDATE mn_cognitive_biases SET by_person_id = target_id WHERE by_person_id = source_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  table_name := 'mn_cognitive_biases'; rows_reassigned := affected; rows_dropped := 0;
  RETURN NEXT;

  UPDATE mn_counterfactuals SET rejected_by_person_id = target_id WHERE rejected_by_person_id = source_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  table_name := 'mn_counterfactuals'; rows_reassigned := affected; rows_dropped := 0;
  RETURN NEXT;

  -- 036: 之前漏掉的 4 张引用表（belief_drift 为 CASCADE 会被删光；其余会被置 NULL）
  -- mn_belief_drift_series UNIQUE (person_id, topic_id, scope_id)
  DELETE FROM mn_belief_drift_series
   WHERE person_id = source_id
     AND (topic_id, COALESCE(scope_id::text, '')) IN (
       SELECT topic_id, COALESCE(scope_id::text, '') FROM mn_belief_drift_series WHERE person_id = target_id
     );
  GET DIAGNOSTICS dropped = ROW_COUNT;
  UPDATE mn_belief_drift_series SET person_id = target_id WHERE person_id = source_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  table_name := 'mn_belief_drift_series'; rows_reassigned := affected; rows_dropped := dropped;
  RETURN NEXT;

  -- mn_focus_map UNIQUE (meeting_id, person_id)
  DELETE FROM mn_focus_map
   WHERE person_id = source_id
     AND meeting_id IN (SELECT meeting_id FROM mn_focus_map WHERE person_id = target_id);
  GET DIAGNOSTICS dropped = ROW_COUNT;
  UPDATE mn_focus_map SET person_id = target_id WHERE person_id = source_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  table_name := 'mn_focus_map'; rows_reassigned := affected; rows_dropped := dropped;
  RETURN NEXT;

  UPDATE mn_tension_moments SET person_id = target_id WHERE person_id = source_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  table_name := 'mn_tension_moments'; rows_reassigned := affected; rows_dropped := 0;
  RETURN NEXT;

  UPDATE mn_meeting_participants SET confirmed_person_id = target_id WHERE confirmed_person_id = source_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  table_name := 'mn_meeting_participants'; rows_reassigned := affected; rows_dropped := 0;
  RETURN NEXT;

  -- 本场绑定 assets.metadata.participantOverrides 里指向 source 的值改指 target
  UPDATE assets a
     SET metadata = jsonb_set(a.metadata, '{participantOverrides}', (
           SELECT COALESCE(jsonb_object_agg(e.key, CASE WHEN e.value = mn_merge_people.source_id::text THEN to_jsonb(mn_merge_people.target_id::text) ELSE to_jsonb(e.value) END), '{}'::jsonb)
             FROM jsonb_each_text(a.metadata->'participantOverrides') e))
   WHERE a.metadata ? 'participantOverrides'
     AND EXISTS (SELECT 1 FROM jsonb_each_text(a.metadata->'participantOverrides') e WHERE e.value = mn_merge_people.source_id::text);
  GET DIAGNOSTICS affected = ROW_COUNT;
  table_name := 'assets.participantOverrides'; rows_reassigned := affected; rows_dropped := 0;
  RETURN NEXT;

  -- 036: 复核数据跟随
  UPDATE mn_unresolved_mentions SET resolved_person_id = target_id WHERE resolved_person_id = source_id;
  DELETE FROM mn_people_not_same WHERE person_a = source_id OR person_b = source_id;
  UPDATE mn_people_merge_candidates SET status = 'merged', decided_at = NOW()
   WHERE status = 'pending' AND ((person_a = source_id AND person_b = target_id) OR (person_a = target_id AND person_b = source_id));

  -- 3. 合并 aliases：target.aliases ∪ {source.canonical_name} ∪ source.aliases，
  --    去重，且排除 target 自己的 canonical（避免 alias = canonical）
  merged_aliases := ARRAY(
    SELECT DISTINCT a FROM unnest(
      target_aliases || ARRAY[source_canonical]::text[] || source_aliases
    ) AS a
    WHERE a IS NOT NULL AND a <> '' AND a <> target_canonical
  );
  UPDATE mn_people
     SET aliases = merged_aliases,
         updated_at = NOW()
   WHERE id = target_id;

  -- 031: 归一 content_entity_id —— target 缺失则继承 source 的
  UPDATE mn_people
     SET content_entity_id = COALESCE(
           (SELECT content_entity_id FROM mn_people WHERE id = target_id),
           (SELECT content_entity_id FROM mn_people WHERE id = source_id))
   WHERE id = target_id;

  -- 4. DELETE source 行（CASCADE 已无引用，因为前面都 reassign 走了）
  DELETE FROM mn_people WHERE id = source_id;
  affected := 1;
  table_name := 'mn_people (source deleted)'; rows_reassigned := 0; rows_dropped := affected;
  RETURN NEXT;

  RETURN;
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- 可审计 / 可撤销合并
-- ============================================================
CREATE OR REPLACE FUNCTION mn_person_ref_columns()
RETURNS TABLE (tbl TEXT, col TEXT) AS $$
  SELECT * FROM (VALUES
    ('mn_role_trajectory_points', 'person_id'), ('mn_speech_quality', 'person_id'),
    ('mn_silence_signals', 'person_id'), ('mn_commitments', 'person_id'),
    ('mn_decisions', 'proposer_person_id'), ('mn_assumptions', 'verifier_person_id'),
    ('mn_open_questions', 'owner_person_id'), ('mn_judgments', 'author_person_id'),
    ('mn_mental_model_invocations', 'invoked_by_person_id'), ('mn_cognitive_biases', 'by_person_id'),
    ('mn_counterfactuals', 'rejected_by_person_id'), ('mn_belief_drift_series', 'person_id'),
    ('mn_focus_map', 'person_id'), ('mn_tension_moments', 'person_id'),
    ('mn_meeting_participants', 'confirmed_person_id')
  ) v(tbl, col);
$$ LANGUAGE sql IMMUTABLE;

-- 合并前快照 + 合并 + 写日志，原子。返回 mn_merge_log.id
DROP FUNCTION IF EXISTS mn_merge_people_logged(UUID, UUID, TEXT, TEXT);
CREATE OR REPLACE FUNCTION mn_merge_people_logged(p_target UUID, p_source UUID, p_method TEXT, p_reason TEXT DEFAULT NULL)
RETURNS UUID AS $$
DECLARE
  v_snap JSONB;
  v_refs JSONB := '{}'::jsonb;
  v_rows JSONB;
  r RECORD;
  v_aff JSONB;
  v_log_id UUID;
BEGIN
  FOR r IN SELECT * FROM mn_person_ref_columns() LOOP
    EXECUTE format('SELECT COALESCE(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) FROM %I t WHERE %I = $1', r.tbl, r.col)
      INTO v_rows USING p_source;
    IF jsonb_array_length(v_rows) > 0 THEN v_refs := v_refs || jsonb_build_object(r.tbl, v_rows); END IF;
  END LOOP;
  v_snap := jsonb_build_object(
    'target', (SELECT to_jsonb(p) - 'embedding' FROM mn_people p WHERE p.id = p_target),
    'source', (SELECT to_jsonb(p) - 'embedding' FROM mn_people p WHERE p.id = p_source),
    'refs', v_refs,
    'overrides', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('asset_id', a.id::text, 'key', e.key))
        FROM assets a, jsonb_each_text(a.metadata->'participantOverrides') e
       WHERE a.metadata ? 'participantOverrides' AND e.value = p_source::text), '[]'::jsonb)
  );
  SELECT COALESCE(jsonb_agg(to_jsonb(m)), '[]'::jsonb) INTO v_aff FROM mn_merge_people(p_target, p_source) m;
  INSERT INTO mn_merge_log (target_id, source_id, method, reason, snapshot, affected)
  VALUES (p_target, p_source, p_method, p_reason, v_snap, v_aff)
  RETURNING id INTO v_log_id;
  RETURN v_log_id;
END;
$$ LANGUAGE plpgsql;

-- 撤销一次合并：恢复 source 行、target 的别名/桥接、各表引用（被 UNIQUE 冲突删掉的行重新插回）
CREATE OR REPLACE FUNCTION mn_undo_merge(p_log_id UUID)
RETURNS INT AS $$
DECLARE
  lg RECORD;
  r RECORD;
  item JSONB;
  src UUID;
  n INT := 0;
  ex BOOLEAN;
BEGIN
  SELECT * INTO lg FROM mn_merge_log WHERE id = p_log_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'merge log % not found', p_log_id USING ERRCODE = '02000'; END IF;
  IF lg.undone_at IS NOT NULL THEN RAISE EXCEPTION 'merge log % already undone', p_log_id USING ERRCODE = '22023'; END IF;
  src := lg.source_id;
  IF NOT EXISTS (SELECT 1 FROM mn_people WHERE id = src) THEN
    INSERT INTO mn_people SELECT * FROM jsonb_populate_record(NULL::mn_people, lg.snapshot->'source');
  END IF;
  UPDATE mn_people p
     SET aliases = ARRAY(SELECT jsonb_array_elements_text(COALESCE(lg.snapshot->'target'->'aliases', '[]'::jsonb))),
         content_entity_id = NULLIF(lg.snapshot->'target'->>'content_entity_id', '')::uuid,
         updated_at = NOW()
   WHERE p.id = lg.target_id;
  FOR r IN SELECT * FROM mn_person_ref_columns() LOOP
    FOR item IN SELECT * FROM jsonb_array_elements(COALESCE(lg.snapshot->'refs'->r.tbl, '[]'::jsonb)) LOOP
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE id = $1)', r.tbl) INTO ex USING (item->>'id')::uuid;
      IF ex THEN
        EXECUTE format('UPDATE %I SET %I = $1 WHERE id = $2', r.tbl, r.col) USING src, (item->>'id')::uuid;
      ELSE
        EXECUTE format('INSERT INTO %I SELECT * FROM jsonb_populate_record(NULL::%I, $1)', r.tbl, r.tbl) USING item;
      END IF;
      n := n + 1;
    END LOOP;
  END LOOP;
  FOR item IN SELECT * FROM jsonb_array_elements(COALESCE(lg.snapshot->'overrides', '[]'::jsonb)) LOOP
    UPDATE assets SET metadata = jsonb_set(metadata, ARRAY['participantOverrides', item->>'key'], to_jsonb(src::text))
     WHERE id::text = item->>'asset_id';
  END LOOP;
  UPDATE mn_merge_log SET undone_at = NOW() WHERE id = p_log_id;
  RETURN n;
END;
$$ LANGUAGE plpgsql;


-- ============================================================
-- Rollback (manual): 重新执行 031 的函数定义；DROP 上述新表/列
-- ============================================================
