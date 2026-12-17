import { editorialReady } from '../storylines/editorial.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import type { KnowledgeProjection, KnowledgeNode } from './projection.js';
import { nodeAnalysis } from './storylineDetail.js';
import { isSignalType } from '../storylines/signals.js';
import { loadSignalEvidence } from './signalEvidence.js';

export const verifiedDocumentPoints = `ARRAY(SELECT jsonb_build_object('unit',pt->>'unit','index',pt->'index','text',pt->>'text')
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.metadata->'documentL1'->'points')='array' THEN a.metadata->'documentL1'->'points' ELSE '[]' END) pt
        WHERE pt->>'unit' IN ('page','paragraph','slide') AND jsonb_typeof(pt->'index')='number'
          AND length(trim(pt->>'text'))>0 AND strpos(a.content,pt->>'text')>0 LIMIT 20)`;

export async function nodeEvidence(
  db: StorylineQueryClient,
  ws: string,
  p: KnowledgeProjection,
  node: KnowledgeNode,
) {
  const { id, kind } = node;
  let upstream: { id: string; label: string }[] = [];
  let points: { unit: string; index: number; text: string }[] = [];
  let summary = '',
    raw: unknown;
  if (kind === 'meeting_question') {
    upstream = (
      await db.query(
        `SELECT m.id,m.title AS label FROM v_question_ledger q JOIN v_mn_meeting m
      ON m.workspace_id=q.workspace_id AND m.id::text IN (q.first_meeting::text,q.last_meeting::text)
      JOIN assets a ON a.workspace_id=$1 AND a.id=m.id::text AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE
        AND a.confidentiality IN ('internal','public') AND a.metadata->>'archived' IS DISTINCT FROM 'true'
      WHERE q.workspace_id=$1 AND q.id::text=$2 ORDER BY m.meeting_date,m.id`,
        [ws, id],
      )
    ).rows;
  } else if (kind === 'document') {
    const {
      rows: [doc],
    } = await db.query(
      `SELECT a.metadata->'archive'->'enrichment' AS enrichment,
      ${verifiedDocumentPoints} AS points
      FROM assets a WHERE a.workspace_id=$1 AND a.id=$2`,
      [ws, id],
    );
    points = doc?.points ?? [];
    raw = doc?.enrichment;
    if ((await db.query("SELECT to_regclass('content_archive_imports') AS ledger")).rows[0].ledger)
      upstream = (
        await db.query(
          `SELECT raw_id AS id,coalesce(nullif(metadata->>'documentId',''),raw_id::text) AS label
        FROM content_archive_imports WHERE workspace_id=$1 AND asset_id=$2 ORDER BY raw_id`,
          [ws, id],
        )
      ).rows;
  } else if (kind === 'meeting_signal' && isSignalType(node.signalType)) {
    const signal = await loadSignalEvidence(db, ws, node.signalType, id);
    if (signal) {
      summary = signal.text;
      raw = signal.raw;
      upstream = [{ id: signal.meetingId, label: signal.meetingTitle }];
    }
  } else {
    const row = (
      await db.query(
        "SELECT metadata->'discussion' AS discussion,metadata->'enrichment' AS enrichment FROM assets WHERE workspace_id=$1 AND id=$2",
        [ws, id],
      )
    ).rows[0];
    const discussion = row?.discussion;
    summary = typeof discussion?.summary === 'string' ? discussion.summary : '';
    raw = { ...discussion, ...discussion?.enrichment, ...row?.enrichment };
    if (node.groupId) upstream = [{ id: node.groupId, label: node.groupId }];
  }
  const lines = p.lines
    .filter((l) => node.lineKeys.includes(l.key))
    .map((l) => ({
      key: l.key,
      label: l.label,
      subjects: p.subjects.filter((s) => l.subjectIds.includes(s.id)).map((s) => s.name),
    }));
  return {
    data: {
      node,
      summary,
      points,
      upstream,
      analysis: nodeAnalysis(id, raw),
      lines,
      choices: p.lines.map(({ key, label }) => ({ key, label })),
      editable: await editorialReady(db),
    },
    meta: p.meta([node]),
  };
}
