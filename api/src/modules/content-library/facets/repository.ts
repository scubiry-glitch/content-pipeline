import type { DatabaseAdapter } from '../types.js';

export type FacetKind = 'program' | 'city' | 'party';
export type ReviewStatus = 'pending' | 'confirmed' | 'rejected';

export async function addFacet(db: DatabaseAdapter, ws: string, asset: string, kind: FacetKind, value: string) {
  await db.query(`INSERT INTO content_document_facets(workspace_id, asset_id, kind, value)
    VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [ws, asset, kind, value]);
  return { asset_id: asset, kind, value };
}
export async function listFacets(db: DatabaseAdapter, ws: string, asset?: string, kind?: FacetKind, value?: string) {
  return (await db.query(`SELECT asset_id, kind, value FROM content_document_facets WHERE workspace_id=$1
    AND ($2::text IS NULL OR asset_id=$2) AND ($3::text IS NULL OR kind=$3)
    AND ($4::text IS NULL OR value=$4) ORDER BY kind,value,asset_id`, [ws, asset ?? null, kind ?? null, value ?? null])).rows;
}

export async function observeEntity(db: DatabaseAdapter, ws: string, entity: string) {
  await db.query(`INSERT INTO content_entity_reviews(workspace_id, entity_id)
    SELECT id, $2 FROM workspaces WHERE id=$1 ON CONFLICT DO NOTHING`, [ws, entity]);
}
export async function listReviews(db: DatabaseAdapter, ws: string, status: ReviewStatus) {
  return (await db.query(`SELECT r.entity_id, e.canonical_name, e.entity_type, r.status, r.observed_at, r.reviewed_at
    FROM content_entity_reviews r JOIN content_entities e ON e.id=r.entity_id
    WHERE r.workspace_id=$1 AND r.status=$2 ORDER BY r.observed_at, r.entity_id`, [ws, status])).rows;
}
export async function decideReview(db: DatabaseAdapter, ws: string, id: string, status: Exclude<ReviewStatus,'pending'>) {
  return (await db.query(`UPDATE content_entity_reviews SET status=$3, reviewed_at=coalesce(reviewed_at,now())
    WHERE workspace_id=$1 AND entity_id=$2 AND status IN ('pending',$3) RETURNING entity_id,status,reviewed_at`,
    [ws, id, status])).rows[0];
}
