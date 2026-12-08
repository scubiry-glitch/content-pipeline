import type { PoolClient } from 'pg';
import { DOCUMENT_CONSUMER } from '../documents/consumer.js';

type Reader = Pick<PoolClient,'query'>;

// Intake counts refer to visible, locally registered assets. A legacy meeting can predate source_kind.
const visible = `SELECT id,title,created_at,updated_at,(pinned IS TRUE OR is_pinned IS TRUE) AS pinned,ai_processing_status,
    CASE WHEN source_kind='discussion' THEN 'discussion'
         WHEN source_kind='meeting' OR type IN ('meeting_minutes','meeting_note','transcript') THEN 'meeting'
         WHEN document_sha256 IS NOT NULL OR source_kind IN ('document','research-report') THEN 'document' END AS kind
  FROM assets WHERE workspace_id=$1 AND is_hidden IS NOT TRUE AND is_deleted IS NOT TRUE`;

export async function ingestProgress(db:Reader, ws:string) {
  const {rows:[counts]} = await db.query(`WITH visible AS (${visible})
    SELECT count(*) FILTER(WHERE kind='meeting')::int AS meetings,
      count(*) FILTER(WHERE kind='document')::int AS documents,
      count(*) FILTER(WHERE kind='discussion')::int AS discussions,
      (SELECT count(*)::int FROM content_archive_imports i JOIN visible a ON a.id=i.asset_id
        WHERE i.workspace_id=$1 AND a.kind='document') AS "archiveRecords",
      (SELECT count(*) FILTER(WHERE c.facts_state='cited')::int FROM content_document_candidates c
        JOIN visible a ON a.id=c.asset_id WHERE c.workspace_id=$1 AND a.kind='document') AS cited,
      (SELECT count(*) FILTER(WHERE c.facts_state='deferred')::int FROM content_document_candidates c
        JOIN visible a ON a.id=c.asset_id WHERE c.workspace_id=$1 AND a.kind='document') AS deferred
    FROM visible`,[ws]);
  return {meeting:{ingested:counts.meetings},document:{ingested:counts.documents,
    archiveRecords:counts.archiveRecords,cited:counts.cited,factsDeferred:counts.deferred},
    discussion:{ingested:counts.discussions,sourceConnected:false}};
}

export async function dailyIngest(db:Reader, ws:string, days:number) {
  return (await db.query(`WITH visible AS (${visible}), calendar AS (
    SELECT (now() AT TIME ZONE 'UTC')::date - n AS day FROM generate_series(0,$2::int-1) n
  ) SELECT to_char(c.day,'YYYY-MM-DD') AS day,
    count(*) FILTER(WHERE a.kind='meeting')::int AS meeting,
    count(*) FILTER(WHERE a.kind='document')::int AS document,
    count(*) FILTER(WHERE a.kind='discussion')::int AS discussion
    FROM calendar c LEFT JOIN visible a ON a.created_at >= c.day::timestamp AT TIME ZONE 'UTC'
      AND a.created_at < (c.day+1)::timestamp AT TIME ZONE 'UTC'
    GROUP BY c.day ORDER BY c.day`,[ws,days])).rows;
}

export async function ingestPins(db:Reader, ws:string, limit:number, offset:number) {
  // A 115 reference may precede the document, or match more than one local asset.
  const {rows} = await db.query(`WITH visible AS (${visible}), pins AS (
    SELECT 'local' AS origin,id AS key,id AS "assetId",title,'linked' AS status
    FROM visible WHERE pinned AND kind='document'
    UNION ALL
    SELECT '115',c.external_id,CASE WHEN count(DISTINCT v.id)=1 THEN min(v.id) END,
      CASE WHEN count(DISTINCT v.id)=1 THEN min(v.title) END,
      CASE count(DISTINCT v.id) WHEN 0 THEN 'unresolved' WHEN 1 THEN 'linked' ELSE 'ambiguous' END
    FROM content_dashboard_config c LEFT JOIN content_archive_imports i ON i.workspace_id=c.workspace_id
      AND i.metadata->>'documentId'=c.external_id
    LEFT JOIN visible v ON v.id=i.asset_id AND v.kind='document'
    WHERE c.workspace_id=$1 AND c.kind='pin' AND c.data->>'pinned'='true'
    GROUP BY c.external_id)
    SELECT * FROM pins ORDER BY origin,key LIMIT $2 OFFSET $3`,[ws,limit,offset]);
  return rows;
}

export async function ingestFailures(db:Reader, ws:string, limit:number, offset:number) {
  // Show operations recorded in this tenant. Error strings may contain upstream document content.
  return (await db.query(`WITH visible AS (${visible}), failures AS (
    SELECT a.kind,a.id AS "assetId",a.id AS "failureId",'asset-analysis' AS stage,a.updated_at AS at
    FROM visible a WHERE a.kind IS NOT NULL AND a.ai_processing_status='failed'
    UNION ALL
    SELECT a.kind,a.id,o.id::text,'document-l1',o.created_at FROM kernel_outbox o
    JOIN visible a ON a.id=o.payload->>'assetId' AND a.kind='document'
    WHERE o.workspace_id=$1 AND o.type='doc.ingested' AND o.status='dead_letter'
      AND NOT EXISTS (SELECT 1 FROM kernel_outbox_consumed r WHERE r.event_id=o.id AND r.workspace_id=$1 AND r.consumer=$4)
  ) SELECT * FROM failures ORDER BY at DESC NULLS LAST,stage,"failureId" LIMIT $2 OFFSET $3`,[ws,limit,offset,DOCUMENT_CONSUMER])).rows;
}
