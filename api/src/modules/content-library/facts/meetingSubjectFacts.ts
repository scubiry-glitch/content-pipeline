import type { IngestFactsQueryClient } from './ingestFacts.js';

export interface MeetingSubjectFact {
  meetingId: string;
  id: string;
  subject: string;
  predicate: string;
  object: string;
  quote: string;
  confidence: number;
  subjectEntityId: string | null;
}

// The asset owns visibility. Do not expand local evidence with aliases from the global entity table.
export async function readMeetingSubjectFacts(
  db: IngestFactsQueryClient,
  workspaceId: string,
  ids: string[],
): Promise<MeetingSubjectFact[]> {
  if (!ids.length) return [];
  const { rows } = await db.query(
    `SELECT a.id AS "meetingId",f.id::text AS id,f.subject,f.predicate,f.object,
       f.context->>'quote' AS quote, f.confidence::float AS confidence,
       f.context->>'subjectEntityId' AS "subjectEntityId"
     FROM content_facts f JOIN assets a ON a.id=f.asset_id AND a.workspace_id=$1
     WHERE a.id=ANY($2::text[]) AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
       AND a.metadata->>'archived' IS DISTINCT FROM 'true' AND a.confidentiality IN ('public','internal')
       AND f.is_current IS TRUE AND f.superseded_by IS NULL AND f.context->>'meetingId'=a.id
       AND f.context->>'source' IN ('staged','claude_cli') AND f.context->>'quote' IS NOT NULL
     ORDER BY a.id,f.id`,
    [workspaceId, ids],
  );
  return rows;
}

export type TypedMeetingSubject = MeetingSubjectFact & {
  createdAt?: string;
  workspaceId: string;
  entityType: 'company' | 'organization' | 'project';
};
// Only check the type of a subject already named and linked by a visible local fact.
// Neither the global canonical name nor any additional aliases are projected into the workspace.
export async function readTypedMeetingSubjects(
  db: IngestFactsQueryClient,
  workspaceId: string,
  ids: string[],
): Promise<TypedMeetingSubject[]> {
  if (!ids.length) return [];
  const { rows } = await db.query(
    `SELECT a.workspace_id::text AS "workspaceId",a.id AS "meetingId",f.id::text AS id,f.subject,f.predicate,f.object,
      f.context->>'quote' AS quote, f.confidence::float AS confidence,
      to_char(f.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
      f.context->>'subjectEntityId' AS "subjectEntityId",e.entity_type AS "entityType"
    FROM content_facts f JOIN assets a ON a.id=f.asset_id AND a.workspace_id=$1
    JOIN content_entities e ON e.id::text=f.context->>'subjectEntityId'
      AND (e.canonical_name=f.subject OR f.subject=ANY(e.aliases))
    WHERE a.id=ANY($2::text[]) AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
      AND a.metadata->>'archived' IS DISTINCT FROM 'true' AND a.confidentiality IN ('public','internal')
      AND f.is_current IS TRUE AND f.superseded_by IS NULL AND f.context->>'meetingId'=a.id
      AND f.context->>'source'='staged' AND f.context->>'quote' IS NOT NULL
      AND e.entity_type IN ('company','organization','project')
    ORDER BY a.id,f.id`,
    [workspaceId, ids],
  );
  return rows;
}
