import { KIND_SPECS, RECALL_KINDS } from '../../src/modules/meeting-notes/runs/staged/stage2Recall.js';
import { readTypedMeetingSubjects } from '../../src/modules/content-library/index.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { meetingFamilies } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { readAttendees } from '../../scripts/knowledge/meeting-relations.js';
import { sequenceIndex, readEdgeTimes } from './meeting-sequence.js';
import { stageRecallStudy, type RecallInput, type StageRow } from './meeting-stage-recall.js';

export async function readStagePool(db: SuggestDb, workspace: string, ids: string[]) {
  const all: StageRow[] = [];
  if (!workspace || !ids.length) return all;
  for (const kind of RECALL_KINDS) {
    const s = KIND_SPECS[kind];
    // Reuse the Stage 2 column and state predicates. Filter the authorized
    // sample before date windows and per-kind limits, then reuse it for both arms.
    const { rows } = await db.query(
      `SELECT n.workspace_id::text AS workspace,a.id AS mid,n.id::text AS id,
 ${s.text} AS text, ${s.person}::text AS actor,${s.raw ?? 'NULL'}::text AS raw,
 ${s.scope ?? 'NULL'}::text AS "nodeScope",n.source='staged' AS staged,(${s.open}) AS open,
 to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
 ARRAY(SELECT DISTINCT r.dst_id::text FROM mn_relations r WHERE r.workspace_id=$1
 AND r.src_id=n.id AND r.meeting_id::text=a.id AND r.rel='about' AND r.status='active') AS entities
 FROM ${s.table} n JOIN assets a ON a.workspace_id=$1 AND a.id=(${s.meetingId})::text
 WHERE n.workspace_id=$1 AND a.id=ANY($2::text[]) AND n.node_status='active' AND n.retracted_at IS NULL
 ${kind === 'counterfactual' ? '' : "AND n.confidentiality IN ('public','internal')"}
 AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE AND a.confidentiality IN ('public','internal')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true' AND length(coalesce(${s.text},''))>0`,
      [workspace, ids],
    );
    for (const row of rows) all.push({ ...row, kind });
  }
  return all;
}

type Source = Parameters<typeof sequenceIndex>;
type Input = Omit<RecallInput, 'docs' | 'edges'> & { docs: Source[1]; context: Source[2] };
const clean = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
export async function auditRecall(db: SuggestDb, input: Input) {
  const ws = input.workspace;
  if (!ws) throw Error('workspace required');
  const sample = input.docs.filter((d) => d.workspace === ws);
  const ids = sample.map((d) => d.id);
  const families = meetingFamilies(
    sample,
    new Map(sample.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const people = await readAttendees(db, ws, ids);
  const facts = await readTypedMeetingSubjects(db, ws, ids);
  const docs = sample.map((d) => {
    const text = clean(d.text);
    return {
      ...d,
      family: families.get(d.id),
      day: input.context.days.get(d.id) ?? '',
      attendees: people.filter((p) => p.workspace === ws && p.meeting === d.id),
      entities: facts.flatMap((f) =>
        f.workspaceId === ws &&
        f.meetingId === d.id &&
        f.subjectEntityId &&
        f.subject &&
        f.quote &&
        clean(f.quote).includes(clean(f.subject)) &&
        text.includes(clean(f.quote))
          ? [{ id: f.subjectEntityId, name: f.subject }]
          : [],
      ),
    };
  });
  const times = await readEdgeTimes(db, ws, input.context.edges);
  const edges = verifiedEdges(ws, docs, input.context).map((e) => ({
    workspace: ws,
    meeting: e.meeting,
    prior: e.prior,
    target: e.target,
    at: times.get(e.id),
  }));
  return stageRecallStudy({ ...input, docs, edges }, await readStagePool(db, ws, ids));
}

export function verifiedEdges(ws: string, docs: Source[1], context: Source[2]) {
  const map = new Map(docs.map((d) => [d.id, d]));
  return context.edges.flatMap((e) => {
    const t = map.get(e.meeting),
      s = map.get(e.prior);
    if (
      e.workspaceId !== ws ||
      !t ||
      !s ||
      !sequenceIndex(ws, [t, s], { days: context.days, edges: [e] })(t.id, s.id, false).edge
    )
      return [];
    return [e];
  });
}
