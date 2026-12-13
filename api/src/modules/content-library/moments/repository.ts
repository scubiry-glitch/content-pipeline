import type { RasterImage } from '../infographics/renderer.js';
import { meetingJoin, revision, sourceAt, sourceType, visible } from './sources.js';
import type { Moment, MomentDb, MomentDraft, MomentSource } from './types.js';

/** A null draft records a skipped revision. Re-evaluate it after the source changes. */
export async function saveMoment(
  db: MomentDb, workspaceId: string, source: MomentSource, draft: MomentDraft | null,
): Promise<void> {
  if (!source.sourceRevision) throw Error('时刻缺少来源版本');
  if (draft && (!draft.quote.trim() || !source.passages.some(
    p => p.turn === draft.turn && p.text.includes(draft.quote),
  ))) throw Error('时刻引文与原文不符');

  // A slow worker cannot replace a newer source revision, even across transactions.
  await db.query(
    `INSERT INTO cl_moments (workspace_id, source_type, source_id, source_revision, kind, title, quote, body, turn)
     SELECT a.workspace_id, $2, a.id, $4::text, $5, $6, $7, $8, $9 FROM assets a ${meetingJoin}
     WHERE ${visible} AND a.id = $3 AND ${sourceType} = $2 AND ${revision} = $4
     FOR SHARE OF a
     ON CONFLICT (workspace_id, source_type, source_id) DO UPDATE SET
       source_revision = EXCLUDED.source_revision, kind = EXCLUDED.kind, title = EXCLUDED.title,
       quote = EXCLUDED.quote, body = EXCLUDED.body, turn = EXCLUDED.turn, created_at = now()
     WHERE cl_moments.source_revision <> EXCLUDED.source_revision`,
    [workspaceId, source.sourceType, source.sourceId, source.sourceRevision,
      draft?.kind ?? null, draft?.title ?? null, draft?.quote ?? null, draft?.body ?? null, draft?.turn ?? null],
  );
}

const currentCards = `FROM cl_moments c
  JOIN assets a ON a.workspace_id = c.workspace_id AND a.id = c.source_id
  ${meetingJoin}
  LEFT JOIN cl_moment_art art ON art.workspace_id = c.workspace_id AND art.kind = c.kind
  WHERE c.workspace_id = $1 AND c.kind IS NOT NULL AND ${visible}
    AND c.source_type = ${sourceType} AND c.source_revision = ${revision}`;

export async function listMoments(
  db: MomentDb, workspaceId: string, filter?: Pick<MomentSource, 'sourceType' | 'sourceId'>,
): Promise<Moment[]> {
  const result = await db.query(
    `SELECT c.id::text, c.kind, c.source_type AS "sourceType", c.source_id AS "sourceId",
       a.title AS "sourceTitle", ${sourceAt} AS "sourceAt", c.title, c.quote, c.body, c.turn,
       c.created_at AS "createdAt", art.image_data IS NOT NULL AS "hasImage"
     ${currentCards}
       ${filter ? 'AND c.source_type = $2 AND c.source_id = $3' : ''}
     ORDER BY c.created_at DESC, c.id LIMIT 24`,
    filter ? [workspaceId, filter.sourceType, filter.sourceId] : [workspaceId],
  );
  return result.rows.map(row => ({
    ...row, createdAt: new Date(row.createdAt).toISOString(), sourceAt: row.sourceAt ? new Date(row.sourceAt).toISOString() : null,
  }));
}

export async function readMomentImage(db: MomentDb, workspaceId: string, id: string): Promise<{
  image: RasterImage;
  createdAt: Date | string;
} | null> {
  const { rows: [art] } = await db.query(
    `SELECT art.mime_type, art.image_data, art.created_at ${currentCards}
       AND c.id = $2 AND art.image_data IS NOT NULL`,
    [workspaceId, id],
  );
  return art ? {
    image: { mimeType: art.mime_type, data: art.image_data.toString('base64') },
    createdAt: art.created_at,
  } : null;
}
