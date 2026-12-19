import { completeStage3 } from '../runs/staged/stageCompletion.js';
import { readRegisteredDecisions } from './registeredDecisions.js';
import { verifiedParticipant } from './pairedParticipants.js';
import { visibleActivityTurns } from './activityTurns.js';
import { matchesAction } from '../runs/staged/actionVersion.js';
import { companyEvidence, companyNames, type CompanyEvidence } from './companyEvidence.js';
import { alignDeliveries, type LocatedDelivery } from './deliveryAlignment.js';
import { organizationSeries, readSeriesActivity, type SeriesFact } from './organizationSeries.js';
import { readOrganizationActions, type OrganizationAction } from './organizationActions.js';
import type { StageEndpoint, StageRelation } from '../../content-library/index.js';
import { factWorkVersions, restoreFactWork, supportsActivity } from '../runs/staged/stageFactWork.js';
import { buildStage0 } from '../runs/staged/stage0.js';
import { eligibleSubject } from './scopeDiscovery.js';
import { conditionalItems, restoreMandates, type WorkContext } from '../runs/staged/stageMandates.js';
import { readProjectFacts } from './projectFacts.js';
import { readActionAnchors, sourceLocator } from './actionSources.js';
import type { WorkDoc } from './stageWork.js';
import type { SuggestDb } from './suggestRepository.js';
import { meetingNames, type MeetingClue } from './subjectGrowth.js';

type Run = {
  workspace: string;
  meeting: string;
  at: string;
  first: boolean;
  last: boolean;
  snapshot: unknown;
  actionVersions?: unknown;
  overflow?: unknown;
  groups?: string;
  commitments?: string;
  runId?: string;
  work?: unknown;
  factSpans?: unknown;
  persistedFacts?: string | null;
  promptVersion?: string;
  assigned?: boolean;
  title?: string;
};

// Never skip a run with no snapshot: a later success must not become first by accident.
export async function readCaptured(db: SuggestDb, ws: string, ids: string[], audit = false): Promise<Run[]> {
  if (!ws || !ids.length) return [];
  return (
    await db.query(
      `WITH runs AS (
 SELECT r.workspace_id::text AS workspace,a.id AS meeting,
 coalesce(a.metadata->>'originalTitle',CASE WHEN a.metadata->>'titleSource' IS DISTINCT FROM 'summary' THEN a.title END) AS title,
 to_char(r.finished_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
 row_number() OVER(PARTITION BY a.id ORDER BY r.finished_at,r.id)=1 AS first,
 row_number() OVER(PARTITION BY a.id ORDER BY r.finished_at DESC,r.id DESC)=1 AS last,
 r.metadata#>'{staged,stage5,overflow}' AS overflow,
 r.metadata#>>'{staged,stage3,groups}' AS groups,
 r.metadata#>>'{staged,stage15,nodes,commitments}' AS commitments,
 r.metadata->'stageActionVersions' AS "actionVersions", r.metadata->'stageMandates' AS snapshot, r.id::text AS "runId",
 ${audit ? `r.metadata#>'{staged,stage3,factSpans}' AS "factSpans",` : ''}
 r.metadata#>>'{staged,stage3,persisted,items,facts}' AS "persistedFacts",
 r.metadata#>>'{staged,stage3,promptVersion}' AS "promptVersion",
 CASE WHEN r.metadata#>>'{staged,stage3,promptVersion}' = ANY($3::text[])
 THEN r.metadata#>'{staged,stage3,factWork}' END AS work,
 (a.metadata#>>'{analysis,_generated,runId}'=r.id::text
 AND r.metadata#>>'{staged,stage5,analysis}'='written'
 AND ${completeStage3("(r.metadata->'staged')")}
 AND r.metadata#>>'{staged,stage3,error}' IS NULL AND r.metadata#>>'{staged,stage5,error}' IS NULL
 AND jsonb_typeof(a.metadata#>'{analysis,summary,actionItems}')='array') AS assigned
 FROM mn_runs r JOIN assets a ON r.scope_id::text=a.id AND a.workspace_id=$1
 WHERE r.workspace_id=$1 AND r.module='mn' AND r.state='succeeded' AND r.scope_kind='meeting'
 AND a.id=ANY($2::text[]) AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE
 AND a.confidentiality IN ('public','internal') AND a.metadata->>'archived' IS DISTINCT FROM 'true'
 AND r.finished_at>=a.created_at)
 SELECT * FROM runs WHERE first OR last`,
      [ws, ids, factWorkVersions],
    )
  ).rows;
}

// Transient only. Neither raw quotation is persisted in a scope or an event.
export type DeliveryProof = {
  workspace: string;
  meeting: string;
  key: string;
  at: string;
  action: string;
  quote: string;
  deliverable: string;
  project?: string;
  provider?: string;
  recipient?: string;
  commissioner?: string;
  context?: WorkContext;
  factKeys?: string[];
  explicitOnly?: true;
};
export type Participation = Pick<DeliveryProof, 'workspace' | 'meeting' | 'key' | 'at' | 'quote'> & {
  name: string;
  kind?: 'project'; // Absent for institutional activity (v10 onwards).
  targetProject?: true;
  matter: string;
  entity?: string;
};
export type DeliveryIndex = Map<
  string,
  {
    projects: string[];
    clients: string[];
    proofs?: DeliveryProof[];
    participants?: Participation[];
    owners?: OrganizationAction[];
    series?: SeriesFact[];
    company?: CompanyEvidence[];
    registered?: Awaited<ReturnType<typeof readRegisteredDecisions>>[number];
  }
>;

export function eligibleCommission(c: WorkContext, deliverable: string, action: string, quote: string) {
  const norm = (s: string) => s.normalize('NFKC').toLowerCase();
  const facts = [c.commissioner, c.objective, c.acceptance];
  return (
    eligibleSubject(deliverable, norm(action), action) &&
    quote.includes(deliverable) &&
    facts.every((x) => x.quote.includes(deliverable) && x.quote.includes(x.value)) &&
    /\p{L}/u.test(c.objective.value) &&
    /[\p{L}\p{N}]/u.test(c.acceptance.value) &&
    eligibleSubject(
      c.commissioner.value,
      norm(c.commissioner.quote),
      [quote, ...facts.map((x) => x.quote)].join(' '),
    )
  );
}

// Verify the full transcript and the current staged node. A later edit of a
// reused node must not satisfy a first-run snapshot with the same identifier.
export function deliveryScopes(
  ws: string,
  docs: Pick<WorkDoc, 'id' | 'workspace' | 'text' | 'nodes' | 'when'>[],
  runs: Run[],
  anchors: Awaited<ReturnType<typeof readActionAnchors>>,
  first: boolean,
  relations: StageRelation[] = [],
  endpoints: StageEndpoint[] = [],
) {
  const result: DeliveryIndex = new Map();
  for (const d of docs) {
    if (!ws || d.workspace !== ws || !d.when) continue;
    const matches = runs.filter(
      (r) => r.workspace === ws && r.meeting === d.id && (first ? r.first : r.last),
    );
    if (matches.length !== 1) continue;
    const [run] = matches;
    if ((!run.snapshot && !run.work) || !run.at || run.at < d.when) continue;
    const stage = buildStage0({ content: d.text });
    const locate = sourceLocator(d.text);
    const nodes = d.nodes.filter((n) => n.originalAction && n.quote && n.sourceText?.trim());
    const marks = anchors.filter((a) => a.workspace === ws && a.meeting === d.id);
    const mandates: LocatedDelivery[] = [];
    // Unlike a directly anchored mandate, a Stage 3 claim needs an independent meeting
    // with the same role. Keep it out of the single-meeting projects and clients.
    const restored = run.runId
      ? restoreFactWork(
          { workspace: ws, meeting: d.id, runId: run.runId, promptVersion: run.promptVersion },
          stage,
          run.work,
          relations,
          d.when,
          run.at,
        )
      : [];
    const visible = new Set(visibleActivityTurns(d.text, stage.turns).map(t => t.n));
    const facts = restored.filter(f => visible.has(f.turn) && locate(f.quote, [f.turn])?.turn === f.turn);
    for (const m of restoreMandates({ workspace: ws, meeting: d.id }, stage, run.snapshot, nodes, visible)) {
      const node = nodes.find((n) => n.key === m.key);
      const action = node?.quote;
      const evidence = marks.filter((a) => a.key === m.key);
      if (
        !action ||
        (m.commissioner &&
          (!eligibleSubject(m.commissioner, m.quote.normalize('NFKC').toLowerCase(), m.quote) ||
            !eligibleSubject(m.deliverable, action.normalize('NFKC').toLowerCase(), action))) ||
        !evidence.length ||
        evidence.some((a) => {
          if (!a.at || a.eligible === false) return true;
          if (a.at <= run.at && run.actionVersions == null) return false;
          return !matchesAction(run, {
            ...a, statement: node?.sourceText, quote: action, actor: node?.actor,
          });
        }) ||
        locate(
          action,
          evidence.flatMap((a) => a.turns ?? []),
        )?.turn !== m.anchor
      )
        continue;
      const context = m.context;
      if (context) {
        if (!eligibleCommission(context, m.deliverable, action, m.quote)) continue;
        const name = context.commissioner.value;
        const org = meetingNames({
          id: d.id,
          title: '',
          date: null,
          text: context.commissioner.quote,
          names: [{ kind: 'client', name }],
        });
        if (!org.clients.includes(name)) continue;
      }
      const names: MeetingClue['names'] = [];
      if (m.project) names.push({ name: m.project, kind: 'project' });
      for (const name of [m.provider, m.recipient, m.commissioner]) if (name) names.push({ name, kind: 'client' });
      // Reuse the same exclusions as raw evidence. Do not interpret a second
      // organization's mention in the same quotation as another participant.
      const accepted = new Set<string>();
      for (const n of names) {
        const { projects: ps, clients: cs } = meetingNames({
          id: d.id,
          title: '',
          date: null,
          text: m.quote,
          names: [n],
        });
        if (!(n.kind === 'project' ? ps : cs).includes(n.name)) continue;
        accepted.add(n.name);
      }
      if (names.every((n) => accepted.has(n.name))) {
        mandates.push({
          turn: m.turn,
          itemStart: m.itemStart,
          workspace: ws,
          meeting: d.id,
          key: m.key,
          at: run.at,
          action,
          quote: m.quote,
          deliverable: m.deliverable,
          project: m.project ?? undefined,
          provider: m.provider ?? undefined,
          recipient: m.recipient ?? undefined,
          ...(m.commissioner ? { commissioner: m.commissioner, explicitOnly: true } : {}),
          ...(context ? { context } : {}),
        });
      }
    }
    // Participation has no direction. Never let it corroborate a transfer.
    const participants: Participation[] = [];
    if (supportsActivity(run.promptVersion)) {
      for (const f of facts) {
        const participant = verifiedParticipant(f, run.runId, relations, endpoints);
        if (participant) participants.push(participant);
      }
    }
    const row = alignDeliveries(
      mandates,
      facts.filter(f => !f.participant && !f.projectActivity),
      conditionalItems({ workspace: ws, meeting: d.id }, stage, run.snapshot),
    );
    if (participants.length) result.set(d.id, { ...row, participants });
    else if (row.projects.length || row.clients.length || row.proofs.length) result.set(d.id, row);
  }
  return result;
}

export async function readDeliveries(
  db: SuggestDb, ws: string, meetings: MeetingClue[], first = false,
  captured?: Awaited<ReturnType<typeof readCaptured>>,
) {
  const runs = captured ?? await readCaptured(
    db,
    ws,
    meetings.map((m) => m.id),
  );
  const selected = runs.filter((r) => r.workspace === ws && (first ? r.first : r.last));
  const roleIds = selected.filter((r) => Array.isArray(r.work) && r.work.length).map((r) => r.meeting);
  const mandateIds = selected
    .filter(
      ({ snapshot: s }) =>
        s && typeof s === 'object' && 'items' in s && Array.isArray(s.items) && s.items.length,
    )
    .map((r) => r.meeting);
  const ids = [...new Set([...roleIds, ...mandateIds])];
  const owners = await readOrganizationActions(db, ws, selected);
  let series: SeriesFact[] = [];
  let company: CompanyEvidence[] = [];
  let endpoints: StageEndpoint[] = [];
  if (selected.length >= 2) {
    const { readStageRelations, readStageEndpoints } = await import('../../content-library/index.js');
    const headings = new Map(
      selected.map((r) => [r.meeting, (r.title ?? '').normalize('NFKC').toLowerCase()]),
    );
    endpoints = await readStageEndpoints(db, ws, [...headings.keys()]);
    const named = endpoints.filter(
      (e) =>
        e.side === 'subject' &&
        !!e.name &&
        (e.entityType === 'company'
          ? e.name.length >= 2
          : e.entityType === 'organization' && e.name.length >= 3),
    );
    const headingsOnly = new Set(
      named
        .filter((e) => headings.get(e.meetingId)?.includes(e.name.normalize('NFKC').toLowerCase()))
        .map((e) => e.meetingId),
    );
    const subjects = new Map<string, Set<string>>();
    const multiple = new Set<string>();
    for (const e of named) {
      const seen = subjects.get(e.meetingId) ?? new Set<string>();
      if (seen.has(e.entity)) multiple.add(e.meetingId);
      seen.add(e.entity);
      subjects.set(e.meetingId, seen);
    }
    const shortNames = named.filter((e) => e.name.length === 2).map((e) => e.meetingId);
    const withActivity = [...new Set([...multiple, ...shortNames])];
    // This prefilter only narrows the reads. Each replay prefix rechecks
    // the exact run, entity, statement and independent meeting families.
    const repeated = new Map<string, Set<string>>();
    for (const e of named) {
      if (e.entityType !== 'company') continue;
      const n = e.name.normalize('NFKC').trim().toLowerCase();
      const members = repeated.get(n) ?? new Set<string>();
      members.add(e.meetingId);
      repeated.set(n, members);
    }
    const titles = [...headings.values()];
    const companies = [...companyNames(endpoints)].filter(
      n => (repeated.get(n)?.size ?? 0) >= 3 || (n.length >= 3 && titles.some(t => t.includes(n))),
    );
    const focused = [...headings]
      .filter(([, t]) => companies.some(n => n.length >= 3 && t.includes(n)))
      .map(([id]) => id);
    const sources = endpoints.filter(e => e.name && companies.includes(e.name.normalize('NFKC').trim().toLowerCase())).map(e => e.meetingId);
    const candidates = [...new Set([...headingsOnly, ...withActivity, ...focused, ...sources])];
    if (candidates.length >= 2) {
      // Growth inputs have a 16K preview. Verify the original turn, including
      // speech beyond the preview, only for meetings with a named subject.
      const { rows } = await db.query(
        `SELECT id,content FROM assets WHERE workspace_id=$1 AND id=ANY($2::text[])
 AND is_hidden IS NOT TRUE AND is_deleted IS NOT TRUE AND metadata->>'archived' IS DISTINCT FROM 'true'
 AND confidentiality IN ('public','internal')`,
        [ws, candidates],
      );
      const bodies = new Map(rows.map((x) => [x.id, x.content]));
      const source = meetings.flatMap((m) => (bodies.get(m.id) ? [{ ...m, text: bodies.get(m.id) }] : []));
      const facts = await readStageRelations(db, ws, candidates);
      if (companies.length) company = companyEvidence(ws, source, selected, facts, endpoints);
      series = organizationSeries(
        ws,
        source,
        selected,
        facts,
        endpoints,
        await readSeriesActivity(db, ws, withActivity),
      );
    }
  }
  const registered = await readRegisteredDecisions(db, ws, meetings, selected);
  if (!registered.length && !ids.length && !owners.length && !series.length && !company.length) return new Map() as DeliveryIndex;
  const relations = roleIds.length
    ? await (await import('../../content-library/index.js')).readStageRelations(db, ws, roleIds)
    : [];
  if (selected.length < 2 && relations.some((r) => r.subjectEntityId || r.objectEntityId)) {
    endpoints = await (await import('../../content-library/index.js')).readStageEndpoints(db, ws, roleIds);
  }
  const facts = mandateIds.length ? await readProjectFacts(db, ws, mandateIds) : new Map();
  const bodies = ids.length
    ? await db.query(
        `SELECT a.id,a.content FROM assets a WHERE a.workspace_id=$1 AND a.id=ANY($2::text[])
 AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE AND a.confidentiality IN ('public','internal')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true'`,
        [ws, ids],
      )
    : { rows: [] };
  const docs = bodies.rows.map((a) => ({
    id: a.id,
    workspace: ws,
    text: a.content ?? '',
    when: meetings.find((m) => m.id === a.id)?.ingestedAt ?? '',
    nodes: facts.get(a.id)?.nodes ?? [],
  }));
  const result = deliveryScopes(
    ws,
    docs,
    runs,
    await readActionAnchors(db, ws, mandateIds),
    first,
    relations,
    endpoints,
  );
  for (const witness of registered) {
    const row = result.get(witness.meeting) ?? { projects: [], clients: [] };
    row.registered = witness;
    result.set(witness.meeting, row);
  }
  for (const c of company) {
    const row = result.get(c.meeting) ?? { projects: [], clients: [] };
    (row.company ??= []).push(c);
    result.set(c.meeting, row);
  }
  for (const s of series) {
    const row = result.get(s.meeting) ?? { projects: [], clients: [] };
    (row.series ??= []).push(s);
    result.set(s.meeting, row);
  }
  for (const a of owners) {
    const row = result.get(a.meeting) ?? { projects: [], clients: [], owners: [] };
    (row.owners ??= []).push(a);
    result.set(a.meeting, row);
  }
  return result;
}
