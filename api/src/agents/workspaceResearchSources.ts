import type { PoolClient } from 'pg';

export interface WorkspaceSource {
  id: string;
  title: string;
  content: string;
  source_date: Date;
  confidentiality: 'public' | 'internal' | 'secret';
}
/** Return only material visible in this workspace at the issue cutoff. */
export async function readWorkspaceSources(
  db: Pick<PoolClient, 'query'>,
  workspaceId: string,
  keywords: string[],
  cutoff: string,
  limit = 15,
): Promise<WorkspaceSource[]> {
  if (!workspaceId) throw new Error('研究来源缺少工作区');
  const terms = [
    ...new Set(keywords.flatMap((q) => q.split(/[、，,\s]+/)).filter((t) => t.length > 1)),
  ].slice(0, 40);
  if (!terms.length) return [];
  const like = terms.map((t) => '%' + t.replace(/[\\%_]/g, (c) => '\\' + c) + '%');
  const r = await db.query(
    `SELECT id,title,left(content,4000) AS content,coalesce(updated_at,created_at) AS source_date,
      CASE WHEN confidentiality IN ('public','internal') THEN confidentiality ELSE 'secret' END AS confidentiality
    FROM assets WHERE workspace_id=$1 AND is_deleted IS NOT TRUE AND is_hidden IS NOT TRUE AND length(trim(content))>0
      AND coalesce(updated_at,created_at)<=$3 AND (title ILIKE ANY($2::text[]) OR content ILIKE ANY($2::text[]))
    ORDER BY (title ILIKE ANY($2::text[])) DESC,coalesce(updated_at,created_at) DESC,id LIMIT $4`,
    [workspaceId, like, cutoff, limit],
  );
  return r.rows;
}
