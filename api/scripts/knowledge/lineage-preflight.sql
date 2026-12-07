-- P4.4. Run on the source database immediately before each copy/cutover.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
WITH meeting_refs AS (
  SELECT id, birth_meeting_id::text AS meeting FROM mn_topic_lineage WHERE birth_meeting_id IS NOT NULL
  UNION
  SELECT l.id, item->>'meeting_id' FROM mn_topic_lineage l
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(lineage_chain)='array' THEN lineage_chain ELSE '[]'::jsonb END
  ) item WHERE item->>'meeting_id' IS NOT NULL
), evidence AS (
  SELECT r.id, a.workspace_id, a.id IS NULL AS missing_ref
  FROM meeting_refs r LEFT JOIN assets a ON a.id=r.meeting
  UNION ALL
  SELECT l.id, s.workspace_id, l.scope_id IS NOT NULL AND s.id IS NULL
  FROM mn_topic_lineage l LEFT JOIN mn_scopes s ON s.id=l.scope_id
), per_line AS (
  SELECT l.id, l.scope_id, count(DISTINCT e.workspace_id) AS owners, bool_or(e.missing_ref) AS missing_ref,
         jsonb_typeof(l.lineage_chain) IS DISTINCT FROM 'array' OR EXISTS (
           SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(l.lineage_chain)='array'
             THEN l.lineage_chain ELSE '[]'::jsonb END) x WHERE NULLIF(x->>'meeting_id','') IS NULL
         ) AS invalid_chain
  FROM mn_topic_lineage l LEFT JOIN evidence e ON e.id=l.id GROUP BY l.id
)
SELECT count(*) AS total, count(*) FILTER (WHERE scope_id IS NULL) AS global_scope,
  count(*) FILTER (WHERE owners=1) AS attributable, count(*) FILTER (WHERE owners=0) AS unowned,
  count(*) FILTER (WHERE owners>1) AS conflicting, count(*) FILTER (WHERE missing_ref) AS missing_references,
  count(*) FILTER (WHERE invalid_chain) AS invalid_chains,
  array_agg(id ORDER BY id) FILTER (WHERE owners<>1 OR missing_ref OR invalid_chain) AS needs_review
FROM per_line;
COMMIT;
