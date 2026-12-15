import type { getMeetingTopicBriefs } from '../../meeting-notes/index.js';
import { verifiedDocumentPoints } from '../views/nodeEvidence.js';
import type { MomentDb, MomentSource } from './types.js';

// Candidate selection, writes and both read endpoints must use the same visibility rules.
// Documents follow the knowledge library's public, cited candidates. No shared-workspace fallback.
export const meetingJoin = `LEFT JOIN v_mn_meeting m ON m.workspace_id = a.workspace_id AND m.id = a.id`;
export const sourceType = `CASE WHEN m.id IS NOT NULL THEN 'meeting' ELSE 'document' END`;
export const sourceAt = `coalesce(m.meeting_date, a.published_at, a.created_at)`;
export const visible = `a.workspace_id = $1
  AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
  AND coalesce(a.metadata->>'archived', 'false') <> 'true'
  AND a.content IS NOT NULL AND a.content <> ''
  AND (m.id IS NOT NULL OR (
    a.source_kind = 'document' AND a.confidentiality = 'public'
    AND EXISTS (SELECT 1 FROM content_document_candidates d
      WHERE d.workspace_id = a.workspace_id AND d.asset_id = a.id AND d.facts_state = 'cited'
        AND d.document_sha256 = a.document_sha256)
  ))`;

// The transcript can arrive before the analysis. A completed run must reopen an earlier skip
// even when it wrote only to derived tables. Keep the UUID column indexable on legacy asset IDs.
const latestAnalysis = `(SELECT jsonb_build_array(r.id, extract(epoch FROM r.finished_at))
  FROM mn_runs r
  WHERE r.workspace_id = a.workspace_id AND r.module = 'mn' AND r.scope_kind = 'meeting'
    AND r.scope_id = CASE WHEN m.id::text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN m.id::uuid END
    AND r.state = 'succeeded' AND r.finished_at IS NOT NULL
    AND coalesce(r.metadata->>'archived','false') <> 'true'
  ORDER BY r.finished_at DESC, r.id DESC LIMIT 1)`;

// Bump when the reading rules in draft.ts change. Checked-but-empty sources are keyed by revision only,
// so a new version re-examines them without deleting rows.
export const momentRulesVersion = 'moments-rules-12';

// Hash the text even if an importer forgot to advance updated_at. Numeric time is session-timezone independent.
export const revision = `encode(sha256(convert_to(jsonb_build_array(
  '${momentRulesVersion}', a.title, a.confidentiality, extract(epoch FROM a.updated_at), encode(sha256(convert_to(a.content, 'UTF8')), 'hex'),
  CASE WHEN m.id IS NOT NULL THEN ${latestAnalysis} ELSE a.metadata #> '{documentL1,points}' END
)::text, 'UTF8')), 'hex')`;

type Candidate = Omit<MomentSource, 'passages' | 'sourceAt'> & {
  sourceAt: Date | string | null;
  points: Array<{ text: string }> | null;
  content?: string | null;
};

function documentPassages(points: Array<{ text: string }> | null, content?: string | null): MomentSource['passages'] {
  const seen = new Set<string>();
  const out: MomentSource['passages'] = [];
  const push = (text: string) => {
    if (!text || seen.has(text)) return;
    seen.add(text);
    out.push({ text, turn: null });
  };
  for (const point of points ?? []) {
    if (point?.text) push(point.text);
  }
  if (typeof content === 'string' && content.length > 0) {
    let inFence = false;
    for (const raw of content.slice(0, 80_000).split(/\r?\n/u)) {
      if (/^\s*```/u.test(raw)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const trimmed = raw.trim();
      if (
        trimmed.length < 9 ||
        /^\s*\|/u.test(raw) ||
        /^[-|:=\s]{4,}$/u.test(trimmed) ||
        /^#{1,6}\s/u.test(trimmed) ||
        /^!\[/u.test(trimmed)
      ) {
        continue;
      }
      push(trimmed);
      if (out.length >= 240) break;
    }
  }
  return out;
}

function meetingPassages(brief: NonNullable<Awaited<ReturnType<typeof getMeetingTopicBriefs>>>) {
  const byText = new Map<string, number>();
  function add(raw: string, turn: number) {
    // The meeting API truncates both excerpts and turn previews at 240 Unicode characters.
    // Never select the dangling tail as if the speaker had stopped there.
    const text = Array.from(raw).length === 240 ? raw.replace(/[^。！？!?\n]+$/u, '') : raw;
    if (text.trim() && !byText.has(text)) byText.set(text, turn);
  }
  for (const topic of brief.topics) {
    for (const { quote, turn } of topic.sourceEvidence ?? []) add(quote, turn);
  }
  // A small detail next to the decision can be worth keeping even when its summary omits it.
  for (const [n, text] of Object.entries(brief.sourceTurnPreviews ?? {})) add(text, Number(n));
  return Array.from(byText, ([text, turn]) => ({ text, turn }));
}

export async function loadMomentSources(
  db: MomentDb, workspaceId: string, limit: number, publicDocumentsOnly = false, meetingsOnly = false,
): Promise<MomentSource[]> {
  if (!Number.isSafeInteger(limit) || limit < 1) return [];
  const result = await db.query(
    `SELECT ${sourceType} AS "sourceType", a.id::text AS "sourceId", ${publicDocumentsOnly ? "''" : 'a.title'} AS "sourceTitle",
      ${sourceAt} AS "sourceAt", ${revision} AS "sourceRevision",
      CASE WHEN m.id IS NULL THEN ${verifiedDocumentPoints} END AS points,
      CASE WHEN m.id IS NULL THEN a.content END AS content
     FROM assets a ${meetingJoin}
     WHERE ${visible}
       ${meetingsOnly ? 'AND m.id IS NOT NULL' : ''}
       ${publicDocumentsOnly ? "AND a.confidentiality='public' AND m.id IS NULL AND a.source_kind='document'" : ''}
       AND NOT EXISTS (SELECT 1 FROM cl_moments c
         WHERE c.workspace_id = a.workspace_id AND c.source_id = a.id AND c.source_type = ${sourceType}
           AND c.source_revision = ${revision})
     ORDER BY a.created_at DESC NULLS LAST, a.id LIMIT $2`,
    [workspaceId, limit],
  );
  const sources: MomentSource[] = [];
  for (const { points, content, sourceAt: at, ...candidate } of result.rows as Candidate[]) {
    let passages: MomentSource['passages'];
    if (candidate.sourceType === 'meeting') {
      if (publicDocumentsOnly) continue;
      // These excerpts have been checked against the referenced turn, unlike topic summaries.
      const meetingNotes = await import('../../meeting-notes/index.js');
      const brief = await meetingNotes.getMeetingTopicBriefs(db, workspaceId, candidate.sourceId, 'workspace');
      if (!brief) continue;
      passages = meetingPassages(brief);
    } else {
      passages = documentPassages(points, content);
    }
    sources.push({ ...candidate, sourceAt: at ? new Date(at).toISOString() : null, passages });
  }
  return sources;
}
