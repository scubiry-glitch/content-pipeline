// api/src/modules/expert-library/knowledgeUpload.ts
// 专家知识材料文件上传 + 同步写入工作区知识库（assets / content-library）。

import { createHash, randomUUID } from 'node:crypto';
import {
  documentFormat,
  extractDocument,
  findDocument,
  storeDocument,
} from '../content-library/index.js';
import { withWorkspaceTx } from '../../kernel/workspace/index.js';
import { addKnowledgeSource } from './knowledgeService.js';
import type { ExpertLibraryDeps, KnowledgeSource } from './types.js';

const TEXT_EXT_RE = /\.(txt|md|markdown|csv|json|html|htm|log)$/i;

export interface UploadKnowledgeFileInput {
  expertId: string;
  buffer: Buffer;
  filename: string;
  mimetype: string;
  title?: string;
  sourceType?: KnowledgeSource['source_type'];
  syncToKb: boolean;
  workspaceId: string | null;
}

export interface UploadKnowledgeFileResult {
  id: string;
  title: string;
  source_type: KnowledgeSource['source_type'];
  summary: string;
  key_insights: string[];
  asset_id: string | null;
  synced_to_kb: boolean;
  filename: string;
}

async function resolveExpertWorkspace(
  deps: ExpertLibraryDeps,
  expertId: string,
  sessionWsId: string | null,
): Promise<{ workspaceId: string | null; expertName: string }> {
  const er = await deps.db.query(
    `SELECT name, workspace_id::text AS workspace_id FROM expert_profiles WHERE expert_id = $1 LIMIT 1`,
    [expertId],
  ).catch(() => ({ rows: [] }));
  const row = er.rows[0] as { name?: string; workspace_id?: string } | undefined;
  let wsId = sessionWsId || row?.workspace_id || null;
  if (!wsId) {
    const def = await deps.db.query(`SELECT id::text AS id FROM workspaces WHERE slug = 'default' LIMIT 1`).catch(() => ({ rows: [] }));
    wsId = (def.rows[0] as { id?: string } | undefined)?.id ?? null;
  }
  return { workspaceId: wsId, expertName: row?.name || expertId };
}

export async function syncTextToKnowledgeBase(
  deps: ExpertLibraryDeps,
  opts: {
    expertId: string;
    expertName: string;
    workspaceId: string | null;
    title: string;
    content: string;
    filename?: string;
    sourceType: string;
  },
): Promise<string | null> {
  if (!opts.workspaceId || !opts.content.trim()) return null;
  const assetId = `asset_${randomUUID().slice(0, 8)}`;
  const tags = [`expert:${opts.expertId}`, opts.expertName, opts.sourceType].filter(Boolean);
  await deps.db.query(
    `INSERT INTO assets (
       id, workspace_id, title, content, content_type, filename,
       source, type, tags, auto_tags, quality_score, source_kind, metadata,
       created_at, updated_at
     ) VALUES ($1, $2::uuid, $3, $4, $5, $6, $7, $8, $9::jsonb, '[]'::jsonb, 75, 'document', $10::jsonb, NOW(), NOW())`,
    [
      assetId,
      opts.workspaceId,
      opts.title,
      opts.content,
      'text/plain',
      opts.filename ?? `${opts.title}.md`,
      `expert-material:${opts.expertId}`,
      opts.sourceType === 'meeting_minutes' ? 'meeting_minutes' : 'file',
      JSON.stringify(tags),
      JSON.stringify({ expert_id: opts.expertId, expert_name: opts.expertName, source_type: opts.sourceType }),
    ],
  );
  return assetId;
}

export async function uploadExpertKnowledgeFile(
  input: UploadKnowledgeFileInput,
  deps: ExpertLibraryDeps,
): Promise<UploadKnowledgeFileResult> {
  const filename = input.filename || 'material.txt';
  const cleanTitle = (input.title?.trim() || filename.replace(/\.[^/.]+$/, '').trim() || '未命名材料');
  const sourceType: KnowledgeSource['source_type'] = input.sourceType || 'publication';

  const format = documentFormat(filename, input.mimetype);
  let text = '';
  let docPoints: Array<{ unit: 'page' | 'paragraph' | 'slide'; index: number; text: string }> = [];
  let signalTier: 'low' | 'medium' | 'high' = 'medium';

  if (format) {
    const extracted = await extractDocument(format, input.buffer).catch(() => {
      throw Object.assign(new Error('无法提取文档文字，请检查文件格式或确认 PDF 含文字层'), { statusCode: 422 });
    });
    text = extracted.text;
    docPoints = extracted.points;
    signalTier = extracted.signalTier;
  } else if (TEXT_EXT_RE.test(filename) || input.mimetype.startsWith('text/')) {
    text = input.buffer.toString('utf8');
  } else {
    throw Object.assign(
      new Error(`暂不支持该文件格式（${filename}），支持 PDF / DOCX / PPTX / MD / TXT / CSV / JSON`),
      { statusCode: 422 },
    );
  }

  const trimmedText = text.trim();
  if (trimmedText.length < 10) {
    throw Object.assign(new Error('提取出的文档正文过短或为空，请检查文件内容'), { statusCode: 422 });
  }

  let assetId: string | null = null;
  if (input.syncToKb) {
    const { workspaceId, expertName } = await resolveExpertWorkspace(deps, input.expertId, input.workspaceId);
    if (workspaceId) {
      if (format) {
        const sha256 = createHash('sha256').update(input.buffer).digest('hex');
        const tags = [`expert:${input.expertId}`, expertName, sourceType].filter(Boolean);
        const stored = await withWorkspaceTx(workspaceId, async (tx) => {
          const existing = await findDocument(tx, workspaceId, sha256);
          if (existing) return existing;
          return storeDocument(tx, workspaceId, {
            id: `asset_${randomUUID().slice(0, 8)}`,
            title: cleanTitle,
            filename,
            format,
            text: trimmedText,
            source: `expert-material:${input.expertId}`,
            assetType: sourceType === 'meeting_minutes' ? 'meeting_minutes' : 'file',
            tags,
            autoTags: [],
            quality: 75,
            embedding: [],
            sha256,
            points: docPoints,
            signalTier,
          });
        });
        if (stored && typeof stored === 'object' && 'id' in stored) {
          assetId = String((stored as { id: unknown }).id);
        }
      } else {
        assetId = await syncTextToKnowledgeBase(deps, {
          expertId: input.expertId,
          expertName,
          workspaceId,
          title: cleanTitle,
          content: trimmedText,
          filename,
          sourceType,
        });
      }
    }
  }

  const saved = await addKnowledgeSource(
    input.expertId,
    {
      source_type: sourceType,
      title: cleanTitle,
      content: trimmedText,
      original_file_url: assetId ? `/assets/${assetId}` : undefined,
      metadata: {
        asset_id: assetId,
        filename,
        synced_to_kb: Boolean(assetId),
      },
    },
    deps,
  );

  return {
    id: saved.id,
    title: cleanTitle,
    source_type: sourceType,
    summary: saved.summary,
    key_insights: saved.key_insights,
    asset_id: assetId,
    synced_to_kb: Boolean(assetId),
    filename,
  };
}
