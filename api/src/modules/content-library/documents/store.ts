import type { PoolClient } from 'pg';
import { publish } from '../../../kernel/events/index.js';
import type { DocumentFormat, DocumentPoint, SignalTier } from './extract.js';

export interface IngestedDocument {
  id: string; title: string; text: string; format: DocumentFormat | 'md' | 'txt'; filename: string;
  source?: string; assetType?: string; tags: string[]; autoTags: string[]; quality: number | null;
  embedding: number[]; domain?: string; taxonomyCode?: string; themeId?: string;
  sha256: string; points: DocumentPoint[]; signalTier: SignalTier;
}

const fields = `id,title,content_type,type AS asset_type,domain,taxonomy_code,theme_id,
  tags,auto_tags,quality_score::float8 AS quality_score,created_at,signal_tier AS "signalTier"`;

export async function findDocument(db: Pick<PoolClient,'query'>, workspaceId: string, sha256: string) {
  const result = await db.query(`SELECT ${fields} FROM assets WHERE workspace_id=$1 AND document_sha256=$2
    AND is_deleted IS NOT TRUE`, [workspaceId, sha256]);
  return result.rows[0];
}

export async function storeDocument(db: PoolClient, workspaceId: string, doc: IngestedDocument) {
  const result = await db.query(`INSERT INTO assets(id,workspace_id,title,content,content_type,filename,
    source,type,tags,auto_tags,quality_score,embedding,domain,taxonomy_code,theme_id,
    document_sha256,signal_tier,source_kind,metadata)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::vector,$13,$14,$15,$16,$17,$18,$19)
    ON CONFLICT (workspace_id,document_sha256) WHERE document_sha256 IS NOT NULL AND is_deleted IS NOT TRUE
    DO NOTHING RETURNING ${fields}`, [
    doc.id, workspaceId, doc.title, doc.text, doc.format, doc.filename, doc.source ?? null,
    doc.assetType || 'file', JSON.stringify(doc.tags), JSON.stringify(doc.autoTags), doc.quality,
    doc.embedding.length ? JSON.stringify(doc.embedding) : null, doc.domain ?? null, doc.taxonomyCode ?? null,
    doc.themeId ?? null, doc.sha256, doc.signalTier, doc.assetType === 'research-report' ? 'research-report' : 'document',
    JSON.stringify({ documentL1: { points: doc.points } }),
  ]);
  if (!result.rows.length) return findDocument(db, workspaceId, doc.sha256);
  await publish(db, { workspaceId, type: 'doc.ingested', payload: { workspaceId, assetId: doc.id, signalTier: doc.signalTier } });
  return result.rows[0];
}
