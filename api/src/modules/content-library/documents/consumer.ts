import type { OutboxHandler } from '../../../kernel/events/index.js';
import { ingestFacts } from '../facts/ingestFacts.js';
import type { DocumentPoint } from './extract.js';

export const DOCUMENT_CONSUMER = 'content-library.document-l1';
type DocumentEvent = { workspaceId: string; assetId: string };
interface DocumentRow {
  id: string;
  title: string;
  content: string;
  document_sha256: string;
  confidentiality: string;
  points: DocumentPoint[] | null;
}

export const consumeDocument: OutboxHandler<DocumentEvent> = async (event, {tx, workspaceId}) => {
  const { assetId } = event.payload;
  if (!assetId || event.payload.workspaceId !== workspaceId) throw new Error('Invalid doc.ingested identity');
  await tx.query("SELECT set_config('app.workspace_id',$1,true)", [workspaceId]);
  const {rows: [doc]} = await tx.query<DocumentRow>(`SELECT id,title,content,document_sha256,confidentiality,
      metadata->'documentL1'->'points' AS points
    FROM assets WHERE workspace_id=$1 AND id=$2 AND document_sha256 IS NOT NULL
      AND is_deleted IS NOT TRUE AND is_hidden IS NOT TRUE FOR SHARE`, [workspaceId,assetId]);
  // An asset deleted or edited since publication no longer supplies these citations.
  if (!doc) return;
  const isPublic = doc.confidentiality === 'public';
  const candidate = await tx.query(`INSERT INTO content_document_candidates(workspace_id,asset_id,document_sha256,facts_state)
    VALUES ($1,$2,$3,$4) ON CONFLICT (workspace_id,asset_id) DO UPDATE SET facts_state=EXCLUDED.facts_state
    WHERE content_document_candidates.facts_state='deferred' AND EXCLUDED.facts_state='cited'
    RETURNING asset_id`,
    [workspaceId,assetId,doc.document_sha256,isPublic ? 'cited' : 'deferred']);
  if (!candidate.rows.length || !isPublic) return;

  if (!Array.isArray(doc.points) || !doc.points.length) throw new Error('Missing document L1 points');
  const facts = doc.points.map((p, ordinal) => {
    if (!p || !['page','slide','paragraph'].includes(p.unit) || !Number.isInteger(p.index) || p.index < 1 ||
        typeof p.text !== 'string' || !p.text.trim() || !doc.content.includes(p.text)) {
      throw new Error('Document quote no longer matches its source');
    }
    return {subject:doc.title, predicate:'原文记载', object:p.text, quote:p.text, confidence:1,
      extraContext:{citation:{unit:p.unit,index:p.index,ordinal:ordinal+1}}};
  });
  const result = await ingestFacts(tx, workspaceId, facts, {assetId, sourceTag:'document_l1',
    replaceSourceTags:[], dedupe:false, baseContext:{workspaceId,documentSha256:doc.document_sha256,kind:'source_excerpt'}});
  if (result.errors.length) throw new Error(result.errors.join(' / '));
};
