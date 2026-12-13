import type { PoolClient } from 'pg';

/** Only independently dated business documents. Undated uploads cannot establish recency. */
export async function readDocumentSignals(db: Pick<PoolClient,'query'>, workspaceId: string, cutoff: string) {
  const result = await db.query(`
    SELECT workspace_id AS workspace,id,id AS meeting,
      coalesce(metadata->>'meeting_id',source_id::text,document_sha256,id) AS canonical,
      'document' AS kind,title,left(content,400) AS text,published_at AS occurred
    FROM assets WHERE workspace_id=$1 AND source_kind='document' AND confidentiality IN ('internal','public')
      AND is_deleted IS NOT TRUE AND is_hidden IS NOT TRUE AND ai_duplicate_of IS NULL
      AND metadata->>'archived' IS DISTINCT FROM 'true' AND updated_at <= $2
      AND published_at BETWEEN $2::timestamptz - interval '7 days' AND $2
      AND title ~ '(专题|汇报|经营|方案|决策|督办)' AND length(trim(content))>0
    ORDER BY published_at DESC,id LIMIT 100`, [workspaceId,cutoff]);
  return result.rows;
}
