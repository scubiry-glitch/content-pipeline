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

export type StageRelation = Pick<
  MeetingSubjectFact,
  'id' | 'meetingId' | 'subject' | 'predicate' | 'object' | 'quote'
> & {
  workspaceId: string;
  createdAt: string;
  turns: number[];
  runId?: string;
  subjectEntityId?: string | null;
  objectEntityId?: string | null;
};

// Preserve the local assertion, including a subject resolved from earlier turns.
// It is a model interpretation, not a registry identity or a Scope assignment.
export async function readStageRelations(
  db: IngestFactsQueryClient,
  workspaceId: string,
  ids: string[],
): Promise<StageRelation[]> {
  if (!workspaceId || !ids.length) return [];
  const { rows } = await db.query(
    `SELECT a.workspace_id::text AS "workspaceId",a.id AS "meetingId",f.id::text AS id,
      f.context->>'subjectEntityId' AS "subjectEntityId",f.context->>'objectEntityId' AS "objectEntityId",
      f.subject,f.predicate,f.object,f.context->>'runId' AS "runId",f.context->>'quote' AS quote,f.context->'anchorTurns' AS turns,
      to_char(f.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
     FROM content_facts f JOIN assets a ON a.id=f.asset_id AND a.workspace_id=$1
     WHERE a.id=ANY($2::text[]) AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
       AND a.metadata->>'archived' IS DISTINCT FROM 'true' AND a.confidentiality IN ('public','internal')
       AND f.context->>'meetingId'=a.id AND f.context->>'source'='staged'
       AND f.is_current IS TRUE AND f.superseded_by IS NULL AND f.context->>'quote' IS NOT NULL
     ORDER BY a.id,f.id`,
    [workspaceId, ids],
  );
  return rows;
}

export type StageEndpoint = Pick<
  TypedMeetingSubject,
  'workspaceId' | 'meetingId' | 'id' | 'entityType' | 'quote'
> & {
  createdAt: string;
  side: 'subject' | 'object';
  name: string;
  entity: string;
  turns: number[];
};

// Keep the grammatical side. An object can be a topic, supplier or comparison target.
// Return only the name recorded on this workspace's own fact.
export async function readStageEndpoints(
  db: IngestFactsQueryClient,
  workspaceId: string,
  ids: string[],
): Promise<StageEndpoint[]> {
  if (!workspaceId || !ids.length) return [];
  const { rows } = await db.query(
    `SELECT a.workspace_id::text AS "workspaceId",a.id AS "meetingId",f.id::text AS id,
      f.context->>'quote' AS quote,f.context->'anchorTurns' AS turns,
      to_char(f.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
      p.side,p.name,p.entity,e.entity_type AS "entityType"
    FROM content_facts f JOIN assets a ON a.id=f.asset_id AND a.workspace_id=$1
    CROSS JOIN LATERAL (VALUES ('subject',f.subject,f.context->>'subjectEntityId'),
      ('object',f.object,f.context->>'objectEntityId')) p(side,name,entity)
    JOIN content_entities e ON e.id::text=p.entity AND (e.canonical_name=p.name OR p.name=ANY(e.aliases))
    WHERE a.id=ANY($2::text[]) AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
      AND a.metadata->>'archived' IS DISTINCT FROM 'true' AND a.confidentiality IN ('public','internal')
      AND f.is_current IS TRUE AND f.superseded_by IS NULL AND f.context->>'meetingId'=a.id
      AND f.context->>'source'='staged' AND f.context->>'quote' IS NOT NULL
      AND e.entity_type IN ('company','organization','project')
    ORDER BY a.id,f.id,p.side`,
    [workspaceId, ids],
  );
  return rows;
}
