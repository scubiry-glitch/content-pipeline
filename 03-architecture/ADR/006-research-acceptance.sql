-- 用本机只读会话执行。$1 是当前工作区 UUID，$2 是首个报期（YYYY-MM-DD）。
-- 同一报期仅核对最新版本，保留版本号供追溯。回执只认 delivered 且附 message_id。
WITH days AS (
  SELECT $2::date + i AS day FROM generate_series(0,2) i
), expected AS (
  SELECT day, p.product, p.workspace_id
    FROM days CROSS JOIN research_products p
   WHERE p.workspace_id=$1 AND p.product IN ('learning','credit-daily')
)
SELECT e.day::text, e.product, r.version, r.state, r.attempts,
  r.input->'config'->>'scheduledAt' AS scheduled_at,
  r.input->'config'->'delivery'->>'mode' AS mode,
  jsonb_array_length(r.input->'gaps') AS collection_gaps,
  jsonb_array_length(r.result->'topics') AS topics,
  (SELECT count(*) FROM jsonb_array_elements(r.result->'topics') t WHERE t ? 'concern') AS internal_or_merged,
  (SELECT count(*) FROM jsonb_array_elements(r.input->'evidence') s
    WHERE s->>'sourceId' IS NOT NULL AND (s->>'observedAt')::timestamptz
      BETWEEN (r.input->>'cutoff')::timestamptz - interval '72 hours' AND (r.input->>'cutoff')::timestamptz) AS fresh_external,
  EXISTS(SELECT FROM research_artifacts a WHERE a.workspace_id=$1 AND a.run_id=r.id AND a.name='report.pdf') AS pdf,
  EXISTS(SELECT FROM research_deliveries d WHERE d.workspace_id=$1 AND d.run_id=r.id AND d.state='delivered' AND d.message_id IS NOT NULL) AS delivered,
  EXISTS(SELECT FROM jsonb_array_elements(r.decisions) d WHERE d->>'stage'='delivery' AND d->>'cardMessageId' IS NOT NULL) AS card_receipt
FROM expected e LEFT JOIN LATERAL (
  SELECT * FROM research_runs r
  WHERE r.workspace_id=$1 AND r.product=e.product AND r.issue_date=e.day AND r.kind IN ('topics','daily')
  ORDER BY r.version DESC LIMIT 1
) r ON true
ORDER BY e.day,e.product;
