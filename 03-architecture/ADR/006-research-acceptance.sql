-- 本机只读。$1 是工作区 UUID，$2 是首个报期（YYYY-MM-DD）。
-- 每个产品每天至少一行。展开全部版本，防止重评覆盖初次失败。旧任务不推断触发来源。
-- 缺期时只显示当前配置供排查，不据此倒推当时是否启用。
WITH expected AS (
  SELECT $2::date + i AS day, product
  FROM generate_series(0,2) i CROSS JOIN (VALUES ('learning'),('credit-daily')) p(product)
), issues AS (
  SELECT e.day, e.product, r.id, r.version, r.state, r.attempts, r.created_at,
         r.input, r.result, r.decisions, coalesce(r.input->'config',p.config) AS cfg
  FROM expected e
  LEFT JOIN research_products p ON p.workspace_id=$1 AND p.product=e.product
  LEFT JOIN research_runs r ON r.workspace_id=$1 AND r.product=e.product AND r.issue_date=e.day
    AND r.kind=CASE WHEN e.product='learning' THEN 'topics' ELSE 'daily' END
)
SELECT i.day::text, i.product, i.version, coalesce(i.state,'missing') AS state,
  CASE WHEN i.id IS NOT NULL THEN coalesce(i.input->>'trigger','unknown') END AS trigger,
  i.cfg->>'timezone' AS timezone, i.cfg->>'scheduledAt' AS scheduled_at,
  CASE WHEN i.id IS NOT NULL AND i.cfg->>'scheduledAt' IS NOT NULL
    THEN to_char(i.day + greatest(i.cfg->>'scheduledAt',i.cfg->>'cutoff')::time,'YYYY-MM-DD HH24:MI:SS') END AS due_local,
  to_char(i.created_at AT TIME ZONE (i.cfg->>'timezone'),'YYYY-MM-DD HH24:MI:SS') AS queued_local,
  i.attempts, a.claims, a.failed_or_expired, a.first_claim_local, a.completed_local,
  i.cfg->'delivery'->>'mode' AS mode,
  jsonb_array_length(i.input->'gaps') AS collection_gaps,
  coalesce(i.result ? 'renderPending',false) AS render_pending,
  jsonb_array_length(i.result->'renderPending'->'topics') AS pending_topics,
  jsonb_array_length(i.result->'candidateGaps') AS review_gaps,
  jsonb_array_length(i.result->'topics') AS topics,
  (SELECT count(*) FROM jsonb_array_elements(i.result->'topics') t WHERE t ? 'concern') AS internal_or_merged,
  -- 仅核对本题实际引用和字段存在性。内容能否改变决策仍需人工判断。
  (SELECT jsonb_agg(jsonb_build_object(
    'ordinal', n, 'track', track,
    'cited', refs.cited, 'internal', refs.internal, 'verified_urls', refs.verified_urls, 'single_urls', refs.single_urls,
    'pending', refs.pending, 'missing', refs.missing,
    'timing', (track='external' OR coalesce(t#>>'{concern,whyNow}','') ~ '[^[:space:]]')
      AND (track='internal' OR coalesce(t->>'incremental','') ~ '[^[:space:]]'),
    'decision', coalesce(t->>'action','') ~ '[^[:space:]]' AND coalesce(t->>'mechanism','') ~ '[^[:space:]]'
      AND (track='external' OR coalesce(t#>>'{concern,question}','') ~ '[^[:space:]]'),
    'countercheck', (track='internal' OR coalesce(t->>'counterClaim','') ~ '[^[:space:]]')
      AND (track='external' OR (coalesce(t#>>'{concern,reference}','') ~ '[^[:space:]]'
        AND coalesce(t#>>'{concern,reconsider}','') ~ '[^[:space:]]'))
  ) ORDER BY n)
  FROM jsonb_array_elements(i.result->'topics') WITH ORDINALITY topics(t,n)
  CROSS JOIN LATERAL (SELECT CASE WHEN t#>>'{concern,resonance}'='true' THEN 'merged'
    WHEN jsonb_typeof(t->'concern')='object' THEN 'internal' ELSE 'external' END AS track) classification
  CROSS JOIN LATERAL (
    SELECT count(*) AS cited, count(*) FILTER (WHERE e->'sourceId'='null'::jsonb) AS internal,
      count(DISTINCT coalesce(nullif(e->>'originalUrl',''),nullif(e->>'sourceUrl','')))
        FILTER (WHERE e->>'sourceId' IS NOT NULL AND e->>'verification'='verified') AS verified_urls,
      count(DISTINCT coalesce(nullif(e->>'originalUrl',''),nullif(e->>'sourceUrl','')))
        FILTER (WHERE e->>'sourceId' IS NOT NULL AND e->>'verification'='single') AS single_urls,
      count(*) FILTER (WHERE e->>'verification'='pending') AS pending,
      count(*) FILTER (WHERE e IS NULL) AS missing
    FROM (SELECT DISTINCT jsonb_array_elements_text(t->'evidenceIds') AS ref) ids
    LEFT JOIN LATERAL (SELECT item AS e FROM jsonb_array_elements(i.input->'evidence') item
      WHERE item->>'id'=ids.ref LIMIT 1) found ON true
  ) refs) AS topic_checks,
  (SELECT count(*) FROM jsonb_array_elements(i.input->'evidence') s
    WHERE s->>'sourceId' IS NOT NULL AND (s->>'observedAt')::timestamptz
      BETWEEN (i.input->>'cutoff')::timestamptz - interval '72 hours' AND (i.input->>'cutoff')::timestamptz) AS fresh_external,
  EXISTS(SELECT FROM research_artifacts f WHERE f.workspace_id=$1 AND f.run_id=i.id AND f.name='report.pdf'
    AND octet_length(f.content)>0) AS pdf,
  EXISTS(SELECT FROM kernel_egress_audit k WHERE k.workspace_id=$1 AND k.channel='feishu'
    AND i.id::text=ANY(k.item_ids) AND k.human_confirmed AND nullif(k.confirmed_by,'') IS NOT NULL
    AND k.decision IN ('allowed','confirmed_allowed')) AS confirmation_logged,
  d.delivery_records, d.delivery_states, d.delivered,
  EXISTS(SELECT FROM jsonb_array_elements(i.decisions) c WHERE c->>'stage'='delivery'
    AND c->>'cardMessageId' ~ '[^[:space:]]') AS card_receipt
FROM issues i
LEFT JOIN LATERAL (
  SELECT count(*) AS claims, count(*) FILTER (WHERE state IN ('expired','failed')) AS failed_or_expired,
         to_char(min(started_at) AT TIME ZONE (i.cfg->>'timezone'),'YYYY-MM-DD HH24:MI:SS') AS first_claim_local,
         to_char(max(finished_at) FILTER (WHERE state='completed') AT TIME ZONE (i.cfg->>'timezone'),'YYYY-MM-DD HH24:MI:SS') AS completed_local
  FROM research_attempts WHERE workspace_id=$1 AND run_id=i.id
) a ON true
LEFT JOIN LATERAL (
  SELECT count(*) AS delivery_records, array_agg(state ORDER BY updated_at) AS delivery_states,
         count(*) FILTER (WHERE state='delivered' AND message_id ~ '[^[:space:]]')>0 AS delivered
  FROM research_deliveries WHERE workspace_id=$1 AND run_id=i.id
) d ON true
ORDER BY i.day,i.product,i.version;
