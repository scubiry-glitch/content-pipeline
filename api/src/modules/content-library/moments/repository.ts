import type { RasterImage } from '../infographics/renderer.js';
import { normalizeLine } from './draft.js';
import { meetingJoin, revision, sourceAt, sourceType, visible } from './sources.js';
import type { Moment, MomentDb, MomentDraft, MomentKind, MomentSource } from './types.js';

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
       quote = EXCLUDED.quote, body = EXCLUDED.body, turn = EXCLUDED.turn, created_at = now(),
       writing_revision = NULL, writing_catalog = NULL, writing_state = NULL,
       writing_lease = NULL, writing_attempts = 0, writing_due_at = NULL, art_scene = NULL
     WHERE cl_moments.source_revision <> EXCLUDED.source_revision`,
    [workspaceId, source.sourceType, source.sourceId, source.sourceRevision,
      draft?.kind ?? null, draft?.title ?? null, draft?.quote ?? null, draft?.body ?? null, draft?.turn ?? null],
  );
}

/** Sentences that differ only by PDF radical glyphs, spacing or punctuation are the same sentence. */
export const momentQuoteKey = (quote: string) =>
  normalizeLine(quote).replace(/[\s"“”'‘’「」『』（）(),,.。!！?？:：;；、~～]/gu, '');

/** Quotes of the cards currently displayed in this workspace. */
export async function displayedMomentQuotes(db: MomentDb, workspaceId: string): Promise<string[]> {
  const { rows } = await db.query(
    `SELECT c.quote FROM cl_moments c JOIN assets a ON a.workspace_id = c.workspace_id AND a.id = c.source_id
      ${meetingJoin}
     WHERE c.workspace_id = $1 AND c.kind IS NOT NULL AND ${visible} AND c.source_revision = ${revision}`,
    [workspaceId],
  );
  return rows.map((row) => row.quote);
}

const cardColumns = `c.id::text, c.kind, c.source_type AS "sourceType", c.source_id AS "sourceId",
       a.title AS "sourceTitle", ${sourceAt} AS "sourceAt", c.title, c.quote, c.body, c.turn,
       c.created_at AS "createdAt", COALESCE(cart.image_data, art.image_data) IS NOT NULL AS "hasImage"`;

const currentCards = `FROM cl_moments c
  JOIN assets a ON a.workspace_id = c.workspace_id AND a.id = c.source_id
  ${meetingJoin}
  LEFT JOIN cl_moment_card_art cart ON cart.workspace_id = c.workspace_id AND cart.moment_id = c.id AND cart.source_revision = c.source_revision
  LEFT JOIN cl_moment_art art ON art.workspace_id = c.workspace_id AND art.kind = c.kind
  WHERE c.workspace_id = $1 AND c.kind IS NOT NULL AND ${visible}
    AND c.source_type = ${sourceType} AND c.source_revision = ${revision}`;

// One displayed card per sentence. Rows written before the write-side check stay in the table.
const onePerQuote = `AND NOT EXISTS (SELECT 1 FROM cl_moments d
  WHERE d.workspace_id = c.workspace_id AND d.quote = c.quote AND d.kind IS NOT NULL AND d.created_at > c.created_at)`;

function card({ cursorAt: _, ...row }: Moment & { cursorAt?: string }): Moment {
  return {
    ...row, createdAt: new Date(row.createdAt).toISOString(), sourceAt: row.sourceAt ? new Date(row.sourceAt).toISOString() : null,
  };
}

export async function listMoments(
  db: MomentDb, workspaceId: string, filter?: Pick<MomentSource, 'sourceType' | 'sourceId'>,
): Promise<Moment[]> {
  const result = await db.query(
    `SELECT ${cardColumns}
     ${currentCards} ${onePerQuote}
       ${filter ? 'AND c.source_type = $2 AND c.source_id = $3' : ''}
     ORDER BY c.created_at DESC, c.id LIMIT 24`,
    filter ? [workspaceId, filter.sourceType, filter.sourceId] : [workspaceId],
  );
  return result.rows.map(card);
}

type Boundary = { at: string; id: string };

export async function listMomentArchive(
  db: MomentDb, workspaceId: string, { kind, cursor }: { kind?: MomentKind; cursor?: Boundary },
): Promise<{ items: Moment[]; cursor: Boundary | null }> {
  // created_at has microsecond precision. Using a JS Date as the boundary skips cards
  // in the same millisecond. Match the existing DESC timestamp / ASC UUID ordering.
  const { rows } = await db.query(
    `SELECT ${cardColumns},
       to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorAt"
     ${currentCards} ${onePerQuote}
       AND ($2::text IS NULL OR c.kind = $2)
       AND ($3::timestamptz IS NULL OR c.created_at < $3 OR (c.created_at = $3 AND c.id > $4::uuid))
     ORDER BY c.created_at DESC, c.id LIMIT 25`,
    [workspaceId, kind ?? null, cursor?.at ?? null, cursor?.id ?? null],
  );
  const last = rows.length > 24 ? rows[23] : null;
  return {
    items: rows.slice(0, 24).map(card),
    cursor: last ? { at: last.cursorAt, id: last.id } : null,
  };
}

export async function readMomentImage(db: MomentDb, workspaceId: string, id: string): Promise<{
  image: RasterImage;
  createdAt: Date | string;
} | null> {
  const { rows: [art] } = await db.query(
    `SELECT COALESCE(cart.mime_type, art.mime_type) AS mime_type,
            COALESCE(cart.image_data, art.image_data) AS image_data,
            COALESCE(cart.created_at, art.created_at) AS created_at
       ${currentCards}
       AND c.id = $2 AND COALESCE(cart.image_data, art.image_data) IS NOT NULL`,
    [workspaceId, id],
  );
  return art ? {
    image: { mimeType: art.mime_type, data: art.image_data.toString('base64') },
    createdAt: art.created_at,
  } : null;
}
