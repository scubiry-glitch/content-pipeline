-- 044-staged-interpretation-source.sql — ADR-005 G4.1 Stage 3 解读层落库
--
-- Stage 3（people / knowledge / tension / meta 四路）产出写入既有的解读层表，source = 'staged'，
-- 与 llm_extracted / claude_cli 平行（同 041 对 5 张节点表的做法）。只放宽 source CHECK，不动数据。
--
-- 涉及 16 张表：mn_judgments / mn_counterfactuals / mn_cognitive_biases / mn_mental_model_invocations /
-- mn_evidence_grades / mn_tensions / mn_tension_moments / mn_consensus_items / mn_consensus_sides /
-- mn_focus_map / mn_speech_quality / mn_silence_signals / mn_role_trajectory_points /
-- mn_decision_quality / mn_meeting_necessity / mn_affect_curve
--
-- 幂等：DROP CONSTRAINT IF EXISTS + ADD（约束重建，不删任何行 / 列）。
--
-- 回滚：
--   先处理 source='staged' 的行（例如 UPDATE ... SET source='llm_extracted' WHERE source='staged'），
--   再把各表 *_source_check 改回
--   CHECK (source IN ('llm_extracted','manual_import','human_edit','restored','claude_cli'))

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'mn_judgments','mn_counterfactuals','mn_cognitive_biases','mn_mental_model_invocations',
    'mn_evidence_grades','mn_tensions','mn_tension_moments','mn_consensus_items','mn_consensus_sides',
    'mn_focus_map','mn_speech_quality','mn_silence_signals','mn_role_trajectory_points',
    'mn_decision_quality','mn_meeting_necessity','mn_affect_curve'
  ] LOOP
    IF to_regclass(t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT IF EXISTS %I', t, t || '_source_check');
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I CHECK (source IN (''llm_extracted'',''manual_import'',''human_edit'',''restored'',''claude_cli'',''staged''))',
        t, t || '_source_check');
    END IF;
  END LOOP;
END $$;
