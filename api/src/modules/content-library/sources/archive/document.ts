import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import type { DocumentPoint } from '../../documents/extract.js';
import type { IngestedDocument } from '../../documents/store.js';

export const archiveWorkspaces = { '98wiki': 'default', '99wiki': '99wiki', 'public-affairs': 'public-affairs' } as const;
export type ArchiveDomain = keyof typeof archiveWorkspaces;

export interface ArchiveRecord {
  id: string;
  sha256: string;
  text_sha256: string;
  title: string;
  original_filename: string;
  extracted_text: string;
  source_domain: ArchiveDomain;
  source_channel: string;
  source_path: string;
  document_id: string;
  document_date: string | null;
  signal_score: string | null;
  signal_tier: 'low' | 'mid' | 'high';
  confidential: boolean;
  confidentiality_reasons: string[] | null;
  document_enrichment: unknown;
  updated_at: string;
}

/** 默认值；运行时以文档归档设置（P6.2）的 secretReasons 为准 */
export const DEFAULT_SECRET_REASONS: readonly string[] = ['商密', '薪酬', '客户名单', '未公开'];
const formats = ['pdf', 'docx', 'pptx', 'md', 'txt'] as const;

/**
 * 归档资产 ID：必须是纯 UUID。
 * 会议分析契约：mn_runs.scope_id / mn_commitments.meeting_id 等 mn_* 列都是 uuid 类型，
 * staged 全链路按 assets.id（文本）定位会议；带前缀的 ID 会让会议资产无法被分析。
 * 归档出处由 metadata.archive 承载，不依赖 ID 前缀。
 */
export const newArchiveAssetId = (): string => randomUUID();

export function archiveDocument(row: ArchiveRecord, secretReasons: readonly string[] = DEFAULT_SECRET_REASONS) {
  const format = formats.find(f => '.' + f === extname(row.original_filename).toLowerCase());
  if (!format) throw new Error('不支持的归档格式');
  if (!/^[a-f0-9]{64}$/.test(row.sha256) || !/^[a-f0-9]{64}$/.test(row.text_sha256)) throw new Error('缺少有效的归档哈希');
  if (!row.extracted_text?.trim() || !row.title?.trim()) throw new Error('缺少归档正文或标题');
  const signalTier = row.signal_tier === 'mid' ? 'medium' : row.signal_tier;
  if (!['low', 'medium', 'high'].includes(signalTier)) throw new Error('未知的归档信号层级');

  const reasons = row.confidentiality_reasons ?? [];
  const confidentiality = reasons.some(r => secretReasons.includes(r)) ? 'secret'
    : row.confidential || reasons.length ? 'internal' : 'public';
  const points: DocumentPoint[] = [];
  // 归档文字已经丢失分页信息，索引仅引用非空段落。
  for (const text of row.extracted_text.split(/\r?\n\s*\n|\r?\n/)) {
    if (text.trim()) points.push({ unit: 'paragraph', index: points.length + 1, text: text.trim().slice(0, 360) });
    if (points.length === 5) break;
  }
  const metadata = { archive: {
    rawRecordId: row.id, documentId: row.document_id, sourceDomain: row.source_domain,
    channel: row.source_channel, path: row.source_path, documentDate: row.document_date,
    sha256: row.sha256, textSha256: row.text_sha256, signalTier: row.signal_tier,
    signalScore: row.signal_score === null ? null : Number(row.signal_score),
    confidentialityReasons: reasons, enrichment: row.document_enrichment,
  } };
  const doc: IngestedDocument = { id: newArchiveAssetId(), title: row.title, filename: row.original_filename,
    format, text: row.extracted_text, source: row.source_domain, tags: [], autoTags: [], quality: null,
    embedding: [], sha256: row.sha256, points, signalTier };
  return { ...doc, metadata, confidentiality };
}
