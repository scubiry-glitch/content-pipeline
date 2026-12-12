import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { ARCHIVE_FALLBACK_MODEL, ARCHIVE_PRIMARY_MODEL } from '../../../../lib/archiveBatch.js';
import { storeDocument } from '../../documents/store.js';
import { newArchiveAssetId } from './document.js';

// Bella 网关模型白名单：跟随归档批次配置（主路由 + 降级），不再写死 glm-5.3-flash
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
const bellaModel = z
  .string()
  .regex(new RegExp(`^(${[ARCHIVE_PRIMARY_MODEL, ARCHIVE_FALLBACK_MODEL].map(escapeRe).join('|')})$`, 'i'));

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const schema = z.object({
  workspace: z.enum(['default', '99wiki']),
  domain: z.enum(['98wiki', '99wiki']),
  path: z.string().min(1),
  confidentiality: z.enum(['public', 'internal', 'secret']),
  format: z.enum(['pdf', 'docx', 'pptx', 'md', 'txt']),
  bella: z
    .object({
      gateway: z.literal('Bella'),
      model: bellaModel,
      promptVersion: z.literal('archive-cited-summary-v1'),
      summary: z.string().min(1).max(2000),
      citations: z.array(z.number().int().positive()).min(1).max(20),
    })
    .optional(),
  sha: digest,
  version: z.string().min(1).max(90),
  worker: z.string().min(1).max(255),
  text: z.string().min(1),
  points: z
    .array(
      z.object({
        unit: z.enum(['paragraph', 'slide', 'page']),
        index: z.number().int().positive(),
        text: z.string().min(1).max(360),
      }),
    )
    .min(1)
    .max(5),
  signalTier: z.enum(['low', 'medium', 'high']),
});
export type ArchiveWorkerResult = z.infer<typeof schema>;

function receiptId(parts: string[]) {
  const bytes = createHash('sha256').update(JSON.stringify(parts)).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

// The caller owns the transaction. The laptop cannot choose a workspace or change a clearance.
export async function saveArchiveWorkerResult(db: PoolClient, input: unknown) {
  const doc = schema.parse(input);
  if (
    doc.path.split('/').some((p) => !p || p === '.' || p === '..') ||
    posix.extname(doc.path).toLowerCase() !== '.' + doc.format ||
    !doc.points.every((p) => doc.text.includes(p.text)) ||
    (doc.bella &&
      (doc.confidentiality !== 'public' || doc.bella.citations.some((i) => i > doc.points.length)))
  )
    throw Error('Invalid archive evidence');
  const ws = (
    await db.query('SELECT id FROM workspaces WHERE slug=$1 AND is_shared=false FOR SHARE', [doc.workspace])
  ).rows[0]?.id;
  if (!ws) throw Error('Expected a private workspace');
  await db.query("SELECT set_config('app.workspace_id',$1,true)", [ws]);
  await db.query("SELECT pg_advisory_xact_lock(hashtext('archive-import:' || $1))", [ws]);
  const id = receiptId(['feishu-archive', doc.domain, doc.path, doc.sha, doc.version]);
  const textHash = createHash('sha256').update(doc.text).digest('hex');
  const prior = await db.query(
    `SELECT asset_id, (text_sha256=$3 AND metadata->'workerParsing'->'points'=$4::jsonb) AS same_evidence
       FROM content_archive_imports WHERE workspace_id=$1 AND raw_id=$2`,
    [ws, id, textHash, JSON.stringify(doc.points)],
  );
  if (prior.rowCount) {
    if (!prior.rows[0].same_evidence) throw Error('Archive receipt evidence differs');
    if (doc.bella) {
      const merged = await db.query(
        `UPDATE content_archive_imports i SET metadata=jsonb_set(i.metadata,'{workerParsing,bella}',$3::jsonb)
      FROM assets a WHERE i.workspace_id=$1 AND i.raw_id=$2 AND (a.workspace_id,a.id)=(i.workspace_id,i.asset_id)
      AND a.confidentiality='public' AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
      AND (i.metadata->'workerParsing'->'bella' IS NULL OR i.metadata->'workerParsing'->'bella'=$3::jsonb)
      RETURNING i.raw_id`,
        [ws, id, JSON.stringify(doc.bella)],
      );
      if (!merged.rowCount) throw Error('Bella receipt conflicts or asset clearance changed');
    }
    return { assetId: prior.rows[0].asset_id, receiptId: id };
  }
  const existing = await db.query(
    `SELECT a.id,a.is_deleted,a.is_hidden FROM assets a WHERE a.workspace_id=$1
    AND (a.document_sha256=$2 OR EXISTS (SELECT 1 FROM content_archive_imports i
      WHERE (i.workspace_id,i.asset_id)=(a.workspace_id,a.id) AND (i.file_sha256=$2 OR i.text_sha256=$3)))
    ORDER BY (a.document_sha256=$2) DESC NULLS LAST,a.id LIMIT 1 FOR UPDATE`,
    [ws, doc.sha, textHash],
  );
  if (existing.rows[0]?.is_deleted || existing.rows[0]?.is_hidden) throw Error('Archived asset is hidden');
  const filename = posix.basename(doc.path);
  const assetId =
    existing.rows[0]?.id ??
    (
      await storeDocument(db, ws, {
        id: newArchiveAssetId(),
        filename,
        title: filename.slice(0, -doc.format.length - 1),
        text: doc.text,
        format: doc.format,
        tags: [],
        autoTags: [],
        source: doc.domain,
        quality: null,
        embedding: [],
        points: doc.points,
        signalTier: doc.signalTier,
        sha256: doc.sha,
      })
    ).id;
  await db.query(
    `UPDATE assets SET confidentiality=CASE WHEN confidentiality='secret' OR $3='secret' THEN 'secret'
    WHEN confidentiality='internal' OR $3='internal' THEN 'internal' ELSE 'public' END
    WHERE workspace_id=$1 AND id=$2 AND confidentiality IS DISTINCT FROM $3
      AND (confidentiality IS NULL OR confidentiality='public' OR $3='secret')`,
    [ws, assetId, doc.confidentiality],
  );
  if (doc.bella) {
    const ok = await db.query(
      "SELECT 1 FROM assets WHERE workspace_id=$1 AND id=$2 AND confidentiality='public'",
      [ws, assetId],
    );
    if (!ok.rowCount) throw Error('Clearance changed');
  }
  const metadata = {
    source: 'feishu-original',
    sourceDomain: doc.domain,
    channel: 'feishu',
    path: doc.path,
    confidentiality: doc.confidentiality,
    workerParsing: {
      version: doc.version,
      worker: doc.worker,
      text: doc.text,
      points: doc.points,
      signalTier: doc.signalTier,
      ...(doc.bella ? { bella: doc.bella } : {}),
    },
  };
  await db.query(
    `INSERT INTO content_archive_imports
    (workspace_id,raw_id,file_sha256,text_sha256,source_updated_at,asset_id,metadata)
    VALUES($1,$2,$3,$4,now(),$5,$6)`,
    [ws, id, doc.sha, textHash, assetId, metadata],
  );
  return { assetId, receiptId: id };
}
