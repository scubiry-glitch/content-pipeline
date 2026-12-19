import { businessBriefs } from './scope/businessBriefs.js';
import { spokenParties } from '../../src/modules/meeting-notes/scope/spokenParties.js';
import { localEvidenceJudge } from './scope-judgment.js';
import { indexExecution } from './scope/projectRetrieval.js';
import { evaluateWork } from './meeting-work.js';
import { referenceAudit, deliveryAudit, deliveryChoices } from './meeting-references.js';
import { businessReport } from './meeting-report.js';
import { familiesForReplay, replayDiscovery, scoreRediscovery } from './meeting-discovery.js';
import { replayTasks } from './meeting-continuity.js';
import { learnFromFeedback, subjectReach } from './meeting-profiles.js';
import { semanticProject } from '../../src/modules/meeting-notes/scope/projectSemantics.js';
import { encodeLocal } from './localEncoder.js';
import { createHash } from 'node:crypto';
import type { Client } from 'pg';
import { titleAuditSample } from './meeting-history.js';
import { businessPlan, type BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import { readGrowthInputs } from '../../src/modules/meeting-notes/scope/subjectGrowth.js';
import { readProjectFacts } from '../../src/modules/meeting-notes/scope/projectFacts.js';
import { readProjectAgendas } from '../../src/modules/meeting-notes/scope/projectAgenda.js';
import { planTags } from '../../src/modules/meeting-notes/scope/autoScope.js';

const hash = (s: string) => createHash('sha256').update(s.replace(/\s+/g, '')).digest('hex');
async function readReplayFeedback(db: Client, ws: string) {
  const excluded = (
    await db.query(
      "select meeting_id,scope_id from mn_scope_suggestions where workspace_id=$1 and state='rejected'",
      [ws],
    )
  ).rows;
  const hasEvents = (await db.query("select to_regclass('mn_scope_tag_events') is not null as ready")).rows[0]?.ready;
  if (hasEvents)
    excluded.push(
      ...(
        await db.query(
          "select meeting_id,scope_id from mn_scope_tag_events where workspace_id=$1 and event='excluded'",
          [ws],
        )
      ).rows,
    );
  const deny = new Set(excluded.map((x) => x.meeting_id + ':' + x.scope_id));
  const refs = (
    await db.query(
      `SELECT m.meeting_id::text as "meetingId",m.bound_by IS NOT NULL as confirmed,s.kind,s.id as "scopeId",
   to_char(m.bound_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "boundAt"
   FROM mn_scope_members m join mn_scopes s on s.id=m.scope_id and s.workspace_id=$1
   WHERE m.workspace_id=$1 AND s.kind IN ('project','client') AND s.status='active'
   AND m.reason IS DISTINCT FROM 'adr008:classification:v1'`,
      [ws],
    )
  ).rows;
  return { refs, deny, hasEvents };
}

export async function auditBusiness(
  db: Client,
  ws: string,
  excludeWs?: string | string[],
  validation = false,
  modelRoot?: string,
  localJudge = false,
  profileMode = false,
  subjectMode = false,
  continuityMode = false,
  discoveryMode = false,
  roleRoot?: string,
  deliveryRoot?: string,
  speechRoot?: string,
  briefRoot?: string,
  methodsOnly:
    | false
    | 'rank'
    | 'three'
    | 'neighbors'
    | 'arrival'
    | 'contrast'
    | 'forecast'
    | 'stack'
    | 'work-cases'
    | 'work-review'
    | 'project-ledger'
    | 'party-ledger'
    | 'obligations'
    | 'mandate-proof'
    | 'captured'
    | 'evolution'
    | 'parallel-actions'
    | 'intake'
    | 'snapshot-work'
    | 'work-transition'
    | 'business-memory'
    | 'memory-trial'
    | 'memory-search'
    | 'open-recall'
    | 'commission-contrast'
    | 'relation-history'
    | 'clarify'
    | 'material-link'
    | 'action-control'
    | 'assignment-control'
    | 'followup'
    | 'witness-transfer'
    | 'original-clients'
    | 'unseen'
    | 'feedback-free'
    | 'reference-sources'
    | 'activity-replay'
    | 'activity-memory'
    | 'memory-prediction'
    | 'memory-budget'
    | 'project-recall'
    | 'project-residual'
    | 'project-language'
    | 'project-witnesses'
    | 'branch-subjects'
    | 'intake-retrieval'
    | 'conditional-ranking'
    | 'work-cohorts'
    | 'dialogue-paths'
    | 'masked-subjects'
    | 'stage-participation'
    | 'emerging-names'
    | 'fact-roles'
    | 'role-evidence'
    | 'story-logic'
    | 'stage-recall'
    | 'directory'
    | 'directory-check'
    | 'name-check'
    | 'archive'
    | 'search'
    | 'intent'
    | 'transfer'
    | 'pairs'
    | 'evidence'
    | 'charters'
    | 'responsibility'
    | 'affinity'
    | 'reach'
    | 'dialogue'
    | 'formation'
    | 'turns' = false,
  attributionRoot?: string,
  projectCards = false,
  definitions = false,
  worklines = false,
  commissions = false,
  hierarchy = false,
  progress = false,
  boundaries = false,
  timeline = false,
  dossiers = false,
  sources = false,
  forest = false,
  contrast = false,
  factPeerRoot?: string,
) {
  if (!(await db.query("select current_setting('transaction_read_only')='on' as safe")).rows[0]?.safe)
    throw Error('read-only required');
  if (contrast && !forest) throw Error('contrast requires project forest');
  if (forest && !sources) throw Error('project forest requires action sources');
  if (sources && (!worklines || !projectCards || methodsOnly))
    throw Error('action sources require project worklines');
  if (dossiers && (!worklines || !commissions || !projectCards || methodsOnly))
    throw Error('dossiers require full project worklines and roles');
  if (timeline && (!worklines || !projectCards || methodsOnly))
    throw Error('timeline requires full worklines');
  if (boundaries && (!worklines || !projectCards || methodsOnly))
    throw Error('boundaries require full worklines');
  if (progress && (!worklines || !projectCards || methodsOnly))
    throw Error('progress requires full worklines');
  if (hierarchy && !commissions && methodsOnly !== 'neighbors')
    throw Error('hierarchy requires commission roles');
  if (commissions && (!projectCards || !worklines)) throw Error('commission roles require full worklines');
  if (projectCards && (!speechRoot || !modelRoot || attributionRoot))
    throw Error('project cards require offline speech baseline');
  if (worklines && !definitions && methodsOnly !== 'neighbors')
    throw Error('worklines require project definitions');
  if (definitions && !projectCards) throw Error('definitions require project cards');
  const exclude = new Set<string>();
  const excludes = Array.isArray(excludeWs) ? excludeWs : excludeWs ? [excludeWs] : [];
  for (const other of excludes) {
    if (
      !(
        await db.query(
          'select 1 from workspaces a join workspaces b on a.owner_id=b.owner_id where a.id=$1 and b.id=$2',
          [ws, other],
        )
      ).rowCount
    )
      throw Error('owner');
  }
  for (const other of excludes) {
    for (const m of (await readGrowthInputs(db, other, null)).meetings) exclude.add(hash(m.text));
  }
  const { meetings: all } = await readGrowthInputs(db, ws, null);
  const meetings = all.filter((m) => !exclude.has(hash(m.text)));
  const scopes: BusinessScope[] = (
    await db.query(
      `SELECT s.id,s.metadata->>'commissionKey' AS "commissionKey",s.metadata->>'ownerEntity' AS "ownerEntity",s.metadata->>'origin'='adr008' AS "classificationOrigin",s.metadata->>'origin'='adr008-delivery' AS "deliveryOrigin",s.parent_scope_id::text AS "parentId",s.entity_id::text AS "entityId",
    to_char(s.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",s.name,s.kind,s.description,s.status,
    array(select a.alias from kernel_registry_entries e join kernel_registry_aliases a on a.entry_id=e.id and a.workspace_id=$1
     where e.workspace_id=$1 and e.kind='scope' and e.state='confirmed' and e.external_key='mn_scope:'||s.id::text and a.alias not like 's-%') aliases
    FROM mn_scopes s WHERE s.workspace_id=$1 AND s.kind IN ('project','client')`,
      [ws],
    )
  ).rows;
  const blocked = (
    await db.query(
      "select name,role from kernel_registry_entries where workspace_id=$1 and kind='scope' and state in ('merged','rejected')",
      [ws],
    )
  ).rows;
  const norm = (s: string) => s.trim().normalize('NFKC').toLowerCase();
  const banned = (s: { name: string; kind: string }) =>
    blocked.some((x) => x.role === s.kind && norm(x.name) === norm(s.name));
  for (const s of scopes) if (banned(s)) s.status = 'blocked';
  const blind = methodsOnly === 'material-link' || methodsOnly === 'followup' || methodsOnly === 'assignment-control' || methodsOnly === 'action-control' || methodsOnly === 'witness-transfer' || methodsOnly === 'original-clients' || methodsOnly === 'unseen' || methodsOnly === 'feedback-free' || methodsOnly === 'clarify';
  if (blind && !validation) throw Error('feedback-free replay requires validation');
  const loadFeedback = async () => readReplayFeedback(db, ws);
  const { refs, deny, hasEvents } = blind
    ? { refs: [], deny: new Set<string>(), hasEvents: false }
    : await loadFeedback();
  const projects = refs.filter((t) => t.kind === 'project');
  const pool = new Map(
    meetings
      .filter((m) => m.date && m.ingestedAt && m.text.trim() && projects.some((p) => p.meetingId === m.id))
      .map((m) => [hash(m.text), m.id]),
  );
  const batches: string[][] = [];
  if ([methodsOnly, localJudge, roleRoot, deliveryRoot, speechRoot, briefRoot].filter(Boolean).length > 1)
    throw Error('select one local evidence experiment');
  discoveryMode ||= !!methodsOnly || !!roleRoot || !!deliveryRoot || !!speechRoot || !!briefRoot;
  continuityMode ||= discoveryMode;
  subjectMode ||= continuityMode;
  const families = discoveryMode ? await familiesForReplay(db, ws, meetings) : undefined;
  const family = (m: (typeof meetings)[number]) => families?.get(m.id) ?? hash(m.text);
  const end = continuityMode ? 23 : subjectMode ? 20 : 17;
  profileMode ||= subjectMode;
  for (let i = 0; i < (profileMode ? end : localJudge ? 8 : 5); i++)
    batches.push([
      ...titleAuditSample(
        [...pool.values()].filter((x) => !batches.flat().includes(x)),
        projects,
      ),
    ]);
  const diagnostic = batches.slice(0, 3).flat(),
    holdout = profileMode ? batches.slice(end - 3, end).flat() : batches.slice(3, 5).flat();
  const prints = new Set(meetings.filter((m) => holdout.includes(m.id)).map(family));
  const input = meetings.filter((m) => validation || !prints.has(family(m)));
  const ids = input.map((m) => m.id);
  // Keep previous semantic cohorts and all profile evaluation batches out of training, including copies.
  const testIds = new Set(
    profileMode ? [...batches.slice(0, 5), ...batches.slice(8, end)].flat() : [...diagnostic, ...holdout],
  );
  const held = new Set(input.filter((m) => testIds.has(m.id)).map(family));
  const training = new Set(input.filter((m) => !held.has(family(m))).map((m) => m.id));
  const history = refs.filter((t) => training.has(t.meetingId) && !deny.has(t.meetingId + ':' + t.scopeId));
  const coverage = { first: new Set<string>(), back: new Set<string>() };
  const isolatedFirst: import('./meeting-stack.js').Proposal[] = [];
  const isolated: import('./meeting-stack.js').Proposal[] = [];
  const base: Record<'first' | 'back', import('./meeting-stack.js').Proposal[]> = { first: [], back: [] };
  let timing: import('./meeting-arrival.js').EvidenceClock | undefined;
  const memoryTrials = ['business-memory', 'memory-trial', 'memory-search', 'memory-budget', 'memory-prediction', 'relation-history', 'clarify', 'material-link', 'action-control', 'assignment-control', 'followup', 'witness-transfer', 'original-clients', 'unseen', 'feedback-free', 'reference-sources', 'activity-replay', 'activity-memory', 'commission-contrast', 'open-recall'];
  const memoryMode = !!methodsOnly && memoryTrials.includes(methodsOnly);
  let memoryTriggers: Set<string> | undefined;
  if (
    methodsOnly === 'fact-roles' ||
    methodsOnly === 'emerging-names' ||
    methodsOnly === 'stage-participation' ||
    methodsOnly === 'masked-subjects' ||
    methodsOnly === 'intake' ||
    methodsOnly === 'snapshot-work' ||
    methodsOnly === 'work-transition' ||
    memoryMode ||
    methodsOnly === 'project-recall' ||
    methodsOnly === 'project-residual' ||
    methodsOnly === 'project-language' ||
    methodsOnly === 'project-witnesses' ||
    methodsOnly === 'branch-subjects' ||
    methodsOnly === 'intake-retrieval' ||
    methodsOnly === 'conditional-ranking' ||
    methodsOnly === 'work-cohorts' ||
    methodsOnly === 'dialogue-paths' ||
    methodsOnly === 'role-evidence' ||
    methodsOnly === 'parallel-actions' ||
    methodsOnly === 'evolution' ||
    methodsOnly === 'party-ledger' ||
    methodsOnly === 'work-review' ||
    methodsOnly === 'arrival' ||
    methodsOnly === 'dialogue' ||
    methodsOnly === 'reach' ||
    methodsOnly === 'directory' ||
    methodsOnly === 'stack' ||
    methodsOnly === 'archive' ||
    methodsOnly === 'search' ||
    methodsOnly === 'intent' ||
    methodsOnly === 'transfer' ||
    methodsOnly === 'pairs' ||
    methodsOnly === 'evidence' ||
    methodsOnly === 'charters' ||
    methodsOnly === 'responsibility' ||
    methodsOnly === 'affinity'
  ) {
    const { arrivalCatalog, replayDeliveryPolicy } = await import('./meeting-arrival.js');
    const registry = await db.query(
      `SELECT id, name, state, ARRAY[]::text[] AS aliases,
       to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
       FROM kernel_registry_entries WHERE workspace_id=$1 AND kind='entity' AND role='subject'`,
      [ws],
    );
    // Alias creation times are not recorded. Use the entity name alone.
    const { readEvidenceClock } = await import('./meeting-role-evidence.js');
    timing = await readEvidenceClock(db, ws, ids, methodsOnly === 'feedback-free');
    const { readIntake, intakeStudy } = await import('./meeting-intake.js');
    const { readCaptured, readDeliveries } = await import('../../src/modules/meeting-notes/scope/deliveryScopes.js');
    const captured = await readCaptured(db, ws, ids, methodsOnly === 'feedback-free');
    const { initialTitles, receipts, sources: receiptSources } = await readIntake(db, ws, ids, blind ? 'feedback-free' : undefined);
    timing.initialTitles = initialTitles;
    if (memoryMode) memoryTriggers = new Set([...timing.finished.keys(), ...receipts.keys()]);
    timing.firstDelivery = await readDeliveries(db, ws, input, true, captured);
    timing.backDelivery = await readDeliveries(db, ws, input, false, captured);
    timing.deliveryPolicy = await replayDeliveryPolicy(db, ws, hasEvents, deny, families ?? new Map(), refs);
    if (validation && coverage) {
      const { readProjectEvidence, independentProjects } = await import(
        '../../src/modules/meeting-notes/scope/projectProof.js'
      );
      const evidence = await readProjectEvidence(db, ws, input, scopes, projects, timing.deliveryPolicy);
      const { readOriginalProjects } = await import('../../src/modules/meeting-notes/scope/originalProject.js');
      const choices = await readOriginalProjects(db, ws, input, scopes, captured);
      if (evidence) {
        for (const [id, project] of independentProjects(evidence, true)) choices.first.set(id, project);
        for (const [id, project] of independentProjects(evidence, false)) choices.back.set(id, project);
      }
      timing.projectChoices = choices;
      // The original-clients comparison retains the old arm without title recovery.
      if (methodsOnly !== 'original-clients') {
        const { readOriginalClients } = await import('../../src/modules/meeting-notes/scope/originalClient.js');
        timing.firstClients = await readOriginalClients(db, [], input, scopes, captured, timing.deliveryPolicy, true);
        timing.originalClients = await readOriginalClients(db, [], input, scopes, captured, timing.deliveryPolicy);
      }
    }
    const arrival = arrivalCatalog(
      ws,
      input.map((m) => ({ ...m, family: family(m) })),
      scopes,
      registry.rows,
      await readProjectAgendas(db, ws, input),
      deny,
      refs,
      banned,
      methodsOnly === 'arrival' ? undefined : coverage,
      methodsOnly === 'work-review' || methodsOnly === 'evolution' || methodsOnly === 'parallel-actions'
        ? { ...base, isolated, isolatedFirst }
        : ['fact-roles', 'emerging-names', 'stage-participation', 'masked-subjects', 'stack', 'directory', 'party-ledger', 'role-evidence', 'intake', 'branch-subjects', 'snapshot-work', 'work-transition', ...memoryTrials, 'project-recall', 'project-residual', 'project-language', 'project-witnesses', 'intake-retrieval', 'conditional-ranking', 'work-cohorts', 'dialogue-paths'].includes(methodsOnly) ? base : undefined,
      timing,
    );
    if (methodsOnly === 'arrival') return { arrival };
    if (['evolution', 'fact-roles', 'emerging-names', 'stage-participation', 'masked-subjects', 'branch-subjects', 'snapshot-work', 'work-transition', ...memoryTrials, 'project-recall', 'project-residual', 'project-language', 'project-witnesses', 'intake-retrieval', 'conditional-ranking', 'work-cohorts', 'dialogue-paths'].includes(methodsOnly)) {
      const { ingressRows } = await import('./meeting-intake.js');
      const { finished } = timing;
      base.first.push(...ingressRows({ input, receipts, catalog: scopes }).filter(r => !finished.has(r.meeting)));
    }
    if (methodsOnly === 'clarify') {
      const { clarify } = await import('../../experiments/scope/meeting-clarification.js');
      const { readIntakeSources } = await import('./meeting-intake-retrieval.js');
      const { readStageRelations } = await import('../../src/modules/content-library/index.js');
      const raw = await readIntakeSources(db, ws, ids);
      return clarify({
        workspace: ws, base, runs: captured, finished: timing.finished,
        facts: await readStageRelations(db, ws, ids),
        docs: input.map(m => ({
          id: m.id, workspace: ws, when: m.ingestedAt ?? '', family: family(m), text: raw.get(m.id)?.text ?? '',
        })),
        catalog: scopes.map(s => ({ ...s, workspace: ws })),
      }, loadFeedback);
    }
    if (blind) {
      const { feedbackFreeReport } = await import('./meeting-feedback-free.js');
      const args = {
        workspace: ws, base,
        docs: input.map(m => ({ id: m.id, workspace: ws, when: m.ingestedAt ?? '', family: family(m) })),
        catalog: scopes.map(s => ({ ...s, workspace: ws })),
      };
      const load = async () => {
        const { readSources } = await import('./meeting-reference-sources.js');
        return { ...await loadFeedback(), sources: await readSources(db, ws, ids) };
      };
      if (methodsOnly === 'witness-transfer' || methodsOnly === 'followup' || methodsOnly === 'assignment-control' || methodsOnly === 'action-control' || methodsOnly === 'material-link') {
        const { transferReport } = await import('./meeting-witness-transfer.js');
        const { readIntakeSources } = await import('./meeting-intake-retrieval.js');
        const { readStageRelations, readStageEndpoints } = await import('../../src/modules/content-library/index.js');
        const raw = await readIntakeSources(db, ws, ids);
        const groups = await familiesForReplay(db, ws, all);
        const sample = {
          ...args, runs: captured, triggers: memoryTriggers!,
          docs: args.docs.map(d => ({ ...d, family: groups.get(d.id), text: raw.get(d.id)?.text ?? '' })),
        };
        if (methodsOnly === 'followup' || methodsOnly === 'assignment-control' || methodsOnly === 'action-control' || methodsOnly === 'material-link') {
          const { actionControl } = await import('./meeting-action-control.js');
          const { readSeriesActivity } = await import('../../src/modules/meeting-notes/scope/organizationSeries.js');
          const study = { ...sample, actions: await readSeriesActivity(db, ws, ids) };
          if (methodsOnly === 'material-link') {
            const { materialReport, readCitations } = await import('./meeting-reference-sources.js');
            return materialReport(study, await readCitations(db, ws), loadFeedback);
          }
          if (methodsOnly === 'followup') {
            const { readAssignmentPeople } = await import('./meeting-assignment-control.js');
            const { readTimelineDates } = await import('./scope/projectTimeline.js');
            const { readEvolution } = await import('./meeting-evolution.js');
            const { readQuestions, followupReport } = await import('../../experiments/scope/meeting-followup.js');
            const people = await readAssignmentPeople(db, ws, study.actions);
            const { days } = await readTimelineDates(db, ws, ids);
            const actions = [...study.actions, ...await readQuestions(db, ws, ids)];
            const { readImplementations } = await import('../../experiments/scope/meeting-implementation.js');
            const implementations = await readImplementations(db, ws, ids);
            const facts = await readStageRelations(db, ws, ids);
            const endpoints = await readStageEndpoints(db, ws, ids);
            const registry = { workspace: timing.deliveryPolicy.workspace, reservations: timing.deliveryPolicy.reservations };
            return followupReport({ ...study, people, days, actions, implementations, facts, endpoints, registry }, () => readEvolution(db, ws, ids), loadFeedback);
          }
          if (methodsOnly === 'assignment-control') {
            if (!modelRoot) throw Error('assignment control requires a local encoder');
            const { readAssignmentPeople, assignmentReport } = await import('./meeting-assignment-control.js');
            const people = await readAssignmentPeople(db, ws, study.actions);
            return assignmentReport({ ...study, people }, loadFeedback, texts => encodeLocal(modelRoot, texts));
          }
          return actionControl(study, loadFeedback);
        }
        return transferReport({
          ...sample,
          facts: await readStageRelations(db, ws, ids), endpoints: await readStageEndpoints(db, ws, ids),
        }, loadFeedback);
      }
      if (methodsOnly === 'unseen' || methodsOnly === 'original-clients') {
        const { unseenReport } = await import('../../experiments/scope/meeting-unseen.js');
        const allFamilies = await familiesForReplay(db, ws, all);
        const before = all.map(m => ({
          id: m.id, workspace: ws, when: m.ingestedAt ?? '', family: allFamilies.get(m.id),
        }));
        const docs = args.docs.map(d => ({ ...d, family: allFamilies.get(d.id) }));
        if (methodsOnly === 'original-clients') {
          const { readOriginalClients } = await import('../../src/modules/meeting-notes/scope/originalClient.js');
          const occupied = new Set(base.back.map(t => t.meeting));
          const additions = await readOriginalClients(db, [], input.filter(m => !occupied.has(m.id)),
            args.catalog, captured, timing.deliveryPolicy);
          const extra = additions.flatMap(t => t.meetings.map(meeting => ({ meeting, scope: t.id! })));
          const variant = { ...args, docs, base: { first: base.first, back: [...base.back, ...extra] } };
          // Freeze all four comparisons before releasing the same references to them.
          const feedback = Promise.resolve().then(load);
          const read = () => feedback;
          const [current, revised, arrivals, revisedArrivals] = await Promise.all([
            feedbackFreeReport({ ...args, docs }, read), feedbackFreeReport(variant, read),
            unseenReport({ ...args, docs }, read, before), unseenReport(variant, read, before),
          ]);
          return { current, revised, arrivals, revisedArrivals };
        }
        return unseenReport({ ...args, docs }, load, before);
      }
      const { readIntakeSources } = await import('./meeting-intake-retrieval.js');
      const { readStageRelations, readStageEndpoints } = await import('../../src/modules/content-library/index.js');
      const { readAttendees } = await import('./meeting-relations.js');
      const { readTopicSources } = await import('./meeting-topic-control.js');
      const { readSeriesActivity } = await import('../../src/modules/meeting-notes/scope/organizationSeries.js');
      const { teamAssignments, readAssignmentPeople } = await import('./meeting-assignment-control.js');
      const texts = await readIntakeSources(db, ws, ids);
      const actions = await readSeriesActivity(db, ws, ids);
      const people = await readAssignmentPeople(db, ws, actions);
      const { readEvolution } = await import('./meeting-evolution.js');
      const { readTimelineDates } = await import('./scope/projectTimeline.js');
      const { readRelationVersions } = await import('../../src/modules/meeting-notes/runs/staged/relationVersion.js');
      const { days } = await readTimelineDates(db, ws, ids);
      const versions = await readRelationVersions(db, ws, ids);
      return feedbackFreeReport(args, load, {
        evolution: { days, versions, ...await readEvolution(db, ws, ids) },
        intake: { triggers: memoryTriggers!, titles: initialTitles },
        attendees: await readAttendees(db, ws, ids, true),
        teams: teamAssignments({
          ...args, runs: captured, actions, people, triggers: memoryTriggers!,
          docs: args.docs.map(d => ({ ...d, text: texts.get(d.id)?.text ?? '' })),
        }),
        topics: await readTopicSources(db, ws, ids),
        agendas: timing.agendas, firstDelivery: timing.firstDelivery, backDelivery: timing.backDelivery,
        registry: timing.deliveryPolicy,
        texts,
        runs: captured,
        facts: await readStageRelations(db, ws, ids),
        endpoints: await readStageEndpoints(db, ws, ids),
      });
    }
    if (methodsOnly === 'reference-sources') {
      if (!validation) throw Error('source audit requires validation');
      const { readIntakeSources } = await import('./meeting-intake-retrieval.js');
      const { readSources, sourceAudit } = await import('./meeting-reference-sources.js');
      const raw = await readIntakeSources(db, ws, ids);
      return sourceAudit({
        workspace: ws, refs, deny, base, sources: await readSources(db, ws, ids),
        docs: input.map(m => ({
          id: m.id, workspace: ws, when: m.ingestedAt ?? '', family: family(m), text: raw.get(m.id)?.text ?? '',
        })),
        catalog: scopes.map(s => ({ ...s, workspace: ws })),
      });
    }
    if (methodsOnly === 'activity-replay' || methodsOnly === 'activity-memory') {
      if (!validation || !attributionRoot) throw Error('activity replay requires validation and an offline model');
      const { readIntakeSources } = await import('./meeting-intake-retrieval.js');
      const { readStageRelations } = await import('../../src/modules/content-library/index.js');
      const { activityReplay } = await import('../../experiments/scope/meeting-activity-replay.js');
      return activityReplay({
        memory: methodsOnly === 'activity-memory',
        ws, docs: input.map(m => ({ ...m, family: family(m) })), scopes, registry: registry.rows,
        agendas: await readProjectAgendas(db, ws, input), deny, refs, banned, clock: timing, base,
        runs: captured, raw: await readIntakeSources(db, ws, ids), facts: await readStageRelations(db, ws, ids),
      }, xs => localEvidenceJudge(attributionRoot, xs, 'participation'),
         xs => localEvidenceJudge(attributionRoot, xs, 'activity-review'));
    }
    if (methodsOnly === 'snapshot-work' || methodsOnly === 'work-transition') {
      if (!validation) throw Error('snapshot work requires validation');
      const { readIntakeSources } = await import('./meeting-intake-retrieval.js');
      const { readSnapshotWork, snapshotStudy } = await import('../../experiments/scope/meeting-snapshot-work.js');
      const { readStageRelations } = await import('../../src/modules/content-library/index.js');
      const raw = await readIntakeSources(db, ws, ids);
      const sample = {
        workspace: ws, refs, deny, base,
        catalog: scopes.map(s => ({ ...s, workspace: ws })),
        docs: input.map(d => ({ workspace: ws, id: d.id, family: family(d), day: d.date?.slice(0,10) ?? '',
          when: d.ingestedAt ?? '', text: raw.get(d.id)?.text ?? '' })),
        records: await readSnapshotWork(db, ws, ids),
        facts: await readStageRelations(db, ws, ids),
      };
      if (methodsOnly === 'snapshot-work') return snapshotStudy(sample);
      if (!modelRoot) throw Error('work transition requires an offline encoder');
      const { transitionStudy } = await import('../../experiments/scope/meeting-work-transition.js');
      return transitionStudy(sample, xs => encodeLocal(modelRoot, xs));
    }
    if (methodsOnly === 'fact-roles') {
      if (!validation || !modelRoot) throw Error('fact roles require validation and an offline encoder');
      const { readIntakeSources } = await import('./meeting-intake-retrieval.js');
      const { readStageRelations } = await import('../../src/modules/content-library/index.js');
      const { readParticipation } = await import('../../experiments/scope/meeting-participation.js');
      const { factRoleStudy } = await import('../../experiments/scope/meeting-fact-roles.js');
      const raw = await readIntakeSources(db, ws, ids);
      return factRoleStudy({
        workspace: ws, runs: timing.finished, refs, deny,
        catalog: scopes.map(s => ({ ...s, workspace: ws })),
        facts: await readStageRelations(db, ws, ids), actions: await readParticipation(db, ws, ids),
        docs: input.map(d => ({ workspace: ws, id: d.id, family: family(d), day: d.date?.slice(0,10) ?? '',
          when: d.ingestedAt ?? '', text: raw.get(d.id)?.text ?? '' })),
      }, base, xs => encodeLocal(modelRoot, xs), factPeerRoot ? xs => encodeLocal(factPeerRoot, xs) : undefined);
    }
    if (methodsOnly === 'masked-subjects' || methodsOnly === 'stage-participation' || methodsOnly === 'emerging-names') {
      if (!validation || !modelRoot) throw Error('masked subjects require validation and an offline encoder');
      const { readIntakeSources } = await import('./meeting-intake-retrieval.js');
      const { readStageEndpoints } = await import('../../src/modules/content-library/index.js');
      const { readReservations } = await import('../../src/modules/meeting-notes/scope/deliveryGrowth.js');
      const { maskedStudy } = await import('../../experiments/scope/meeting-masked-subjects.js');
      const raw = await readIntakeSources(db, ws, ids);
      const sample = {
        workspace: ws, runs: timing.finished, receipts: new Set(receipts.keys()), refs, deny,
        reservations: await readReservations(db, ws), facts: await readStageEndpoints(db, ws, ids),
        catalog: scopes.map(s => ({ ...s, workspace: ws })),
        docs: input.map(d => ({ workspace: ws, id: d.id, family: family(d), day: d.date?.slice(0,10) ?? '',
          when: d.ingestedAt ?? '', text: raw.get(d.id)?.text ?? '' })),
      };
      if (methodsOnly === 'emerging-names') {
        const { readParticipation } = await import('../../experiments/scope/meeting-participation.js');
        const { emergingStudy } = await import('../../experiments/scope/meeting-emerging-names.js');
        return emergingStudy({ ...sample, statements: await readParticipation(db, ws, ids) }, base);
      }
      if (methodsOnly === 'stage-participation') {
        const { readParticipation, participationStudy } = await import('../../experiments/scope/meeting-participation.js');
        const statements = await readParticipation(db, ws, ids);
        return participationStudy({ ...sample, statements }, base, xs => encodeLocal(modelRoot, xs));
      }
      return maskedStudy(sample, base, xs => encodeLocal(modelRoot, xs));
    }
    if (methodsOnly === 'intake-retrieval' || methodsOnly === 'dialogue-paths' || methodsOnly === 'conditional-ranking' || methodsOnly === 'work-cohorts') {
      if (!validation || !modelRoot) throw Error('intake retrieval requires validation and an offline encoder');
      const { readIntakeSources, intakeRetrievalStudy } = await import('./meeting-intake-retrieval.js');
      const raw = await readIntakeSources(db, ws, ids);
      const docs = input.map(d => ({
        id: d.id, workspace: ws, family: family(d), when: d.ingestedAt ?? '', day: d.date?.slice(0,10) ?? '',
        title: raw.get(d.id)?.title ?? '', text: raw.get(d.id)?.text ?? '',
      }));
      const cohort = {
        workspace: ws, catalog: scopes.map(s => ({ ...s, workspace: ws })), refs, deny,
        triggered: new Set([...timing.finished.keys(), ...receipts.keys()]), docs,
      };
      if (methodsOnly === 'conditional-ranking' || methodsOnly === 'work-cohorts') {
        const study = methodsOnly === 'work-cohorts'
          ? (await import('../../experiments/scope/meeting-work-cohorts.js')).cohortStudy
          : (await import('../../experiments/scope/meeting-conditional-ranking.js')).rankingStudy;
        const { readActionAnchors } = await import('../../src/modules/meeting-notes/scope/actionSources.js');
        const facts = await readProjectFacts(db, ws, ids);
        return study({
          ...cohort, runs: timing.finished, anchors: await readActionAnchors(db, ws, ids),
          nodes: new Map(docs.map(d => [d.id, facts.get(d.id)?.nodes ?? []])),
        }, base, xs => encodeLocal(modelRoot, xs));
      }
      const { readLogic } = await import('../../experiments/scope/meeting-story-logic.js');
      const { nodes, edges } = await readLogic(db, ws, ids);
      if (methodsOnly === 'dialogue-paths') {
        const { readDialogue, dialogueStudy } = await import('../../experiments/scope/meeting-dialogue-paths.js');
        const { dialogueSubjects } = await import('../../experiments/scope/meeting-dialogue-subjects.js');
        const { readStageRelations, readStageEndpoints } = await import('../../src/modules/content-library/index.js');
        const sample = { ...cohort, nodes, edges, runs: timing.finished, records: await readDialogue(db, ws, ids) };
        const subjects = dialogueSubjects({
          ...sample, facts: await readStageRelations(db, ws, ids), endpoints: await readStageEndpoints(db, ws, ids),
        });
        return { subjects, ...await dialogueStudy(sample, base, xs => encodeLocal(modelRoot, xs)) };
      }
      return intakeRetrievalStudy(cohort, base, xs => encodeLocal(modelRoot, xs), { workspace: ws, docs, nodes, edges, runs: timing.finished });
    }
    if (methodsOnly === 'intake') {
      if (!validation) throw Error('intake requires validation');
      return intakeStudy({
        workspace: ws, input: input.map(m => ({ ...m, family: family(m) })),
        catalog: scopes, refs, deny, receipts, sources: receiptSources, finished: timing.finished, base,
      });
    }
  }
  const facts = await readProjectFacts(db, ws, ids);
  const source = (
    await db.query(
      `select a.id,a.content as text, a.metadata->'analysis'->'summary'->'scqa' as goal,
    a.metadata->'analysis'->'summary'->>'decision' AS narrative
   from assets a where a.workspace_id=$1 and a.id=ANY($2::text[]) and a.is_deleted is not true and a.is_hidden is not true
   and a.confidentiality in ('internal','public') and a.metadata->>'archived' is distinct from 'true'`,
      [ws, ids],
    )
  ).rows;
  const risk = (
    await db.query(
      `SELECT r.metadata->>'firstRaisedMeetingId' AS id,item->>'name' AS name
    FROM mn_risks r CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r.metadata->'about')='array' THEN r.metadata->'about' ELSE '[]' END) item
    WHERE r.workspace_id=$1 AND r.metadata->>'firstRaisedMeetingId'=ANY($2::text[]) AND r.retracted_at IS NULL
      AND r.node_status='active' AND r.confidentiality IN ('public','internal') AND item->>'name' IS NOT NULL`,
      [ws, ids],
    )
  ).rows;
  const docs = input.map((m) => {
    const raw = source.find((t) => t.id === m.id);
    const f = facts.get(m.id);
    return {
      id: m.id,
      family: families?.get(m.id),
      title: m.title,
      decisionSummary: typeof raw?.narrative === 'string' ? raw.narrative : undefined,
      text: raw?.text ?? m.text,
      when: m.ingestedAt ?? '',
      nodes: f?.nodes ?? [],
      targets: f?.targets,
      links: f?.links ?? new Set<string>(),
      affected: risk.filter((r) => r.id === m.id).map((r) => r.name),
      goals: [raw?.goal?.question, raw?.goal?.answer].filter((t) => typeof t === 'string') as string[],
    };
  });
  if (memoryMode || methodsOnly === 'project-recall' || methodsOnly === 'project-witnesses' || methodsOnly === 'project-language' || methodsOnly === 'project-residual') {
    if (!validation || !timing) throw Error('project witnesses require validation');
    const { readActionAnchors } = await import('../../src/modules/meeting-notes/scope/actionSources.js');
    const { witnessStudy } = await import('../../experiments/scope/meeting-project-witnesses.js');
    const days = new Map(input.map(d => [d.id, d.date?.slice(0, 10) ?? '']));
    const evidence = {
      workspace: ws, docs: docs.map(d => ({ ...d, workspace: ws, day: days.get(d.id) ?? '' })),
      catalog: scopes.map(s => ({ ...s, workspace: ws })), deny, refs,
      finished: timing.finished, anchors: await readActionAnchors(db, ws, ids),
    };
    if (methodsOnly === 'project-witnesses') return witnessStudy(evidence, base);
    const { readCaptured } = await import('../../src/modules/meeting-notes/scope/deliveryScopes.js');
    const { readStageRelations, readStageEndpoints } = await import('../../src/modules/content-library/index.js');
    const { languageStudy } = await import('../../experiments/scope/meeting-project-language.js');
    const factsById = new Map((await readStageRelations(db, ws, ids)).map(f => [f.id, f]));
    const endpoints = await readStageEndpoints(db, ws, ids);
    const subjects = endpoints.flatMap(e => {
      const f = factsById.get(e.id);
      if (!f || e.side !== 'subject' || f.meetingId !== e.meetingId || f.workspaceId !== e.workspaceId ||
          f.subject !== e.name || f.quote !== e.quote) return [];
      return [{ ...f, entity: e.entity, entityType: e.entityType }];
    });
    const sample = { ...evidence, subjects, runs: await readCaptured(db, ws, ids) };
    if (memoryMode) {
      if (!modelRoot || !memoryTriggers) throw Error('business memory requires an offline encoder and event times');
      const { businessMemoryStudy } = await import('../../experiments/scope/meeting-business-memory.js');
      const { readTimelineDates } = await import('./scope/projectTimeline.js');
      const explicit = await readTimelineDates(db, ws, ids);
      const dated = { ...sample, docs: sample.docs.map(d => ({ ...d, day: explicit.days.get(d.id) ?? '' })) };
      if (methodsOnly === 'open-recall') {
        const { openRecall } = await import('../../experiments/scope/meeting-open-recall.js');
        const { readEvolution } = await import('./meeting-evolution.js');
        return openRecall(dated, base, xs => encodeLocal(modelRoot, xs), memoryTriggers, await readEvolution(db, ws, ids));
      }
      if (methodsOnly === 'commission-contrast') {
        const { commissionContrast } = await import('../../experiments/scope/meeting-commission-contrast.js');
        const { verifiedEvolution } = await import('./scope/evolutionGraph.js');
        const { readEvolution } = await import('./meeting-evolution.js');
        const graph = verifiedEvolution({
          workspace: ws, docs: dated.docs, runs: dated.finished, ...await readEvolution(db, ws, ids),
        });
        const reports = new Set(graph.ordered.filter(e => ['progresses', 'completes'].includes(e.rel)).map(e => e.meeting));
        return commissionContrast({ ...dated, facts: [...factsById.values()], endpoints }, base, reports,
          xs => encodeLocal(modelRoot, xs));
      }
      if (methodsOnly === 'relation-history') {
        const { historyStudy } = await import('../../experiments/scope/meeting-relation-history.js');
        return historyStudy(db, dated, base, timing);
      }
      if (methodsOnly === 'memory-prediction') {
        if (!attributionRoot) throw Error('prediction requires an offline model');
        const { predictionStudy } = await import('../../experiments/scope/meeting-memory-prediction.js');
        const { readEvolution } = await import('./meeting-evolution.js');
        const { readRelationVersions } = await import('../../src/modules/meeting-notes/runs/staged/relationVersion.js');
        return predictionStudy(dated, base, xs => encodeLocal(modelRoot, xs), memoryTriggers,
          xs => localEvidenceJudge(attributionRoot, xs, 'memory-prediction'), {
            ...await readEvolution(db, ws, ids), versions: await readRelationVersions(db, ws, ids),
          });
      }
      if (methodsOnly === 'memory-budget') {
        const { budgetTrial } = await import('../../experiments/scope/meeting-memory-budget.js');
        return budgetTrial(dated, base, xs => encodeLocal(modelRoot, xs), memoryTriggers,
          attributionRoot ? xs => localEvidenceJudge(attributionRoot, xs, 'memory-budget') : undefined);
      }
      if (methodsOnly === 'memory-search') {
        if (!attributionRoot) throw Error('memory search requires a local model');
        const { searchTrial } = await import('../../experiments/scope/meeting-memory-search.js');
        return searchTrial(dated, base, xs => encodeLocal(modelRoot, xs), memoryTriggers,
          xs => localEvidenceJudge(attributionRoot, xs, 'memory-link'));
      }
      if (methodsOnly === 'memory-trial') {
        if (!attributionRoot) throw Error('memory trial requires a local model');
        const { memoryTrial } = await import('../../experiments/scope/meeting-memory-trial.js');
        return memoryTrial(dated, base, xs => encodeLocal(modelRoot, xs), memoryTriggers,
          (xs, mode) => localEvidenceJudge(attributionRoot, xs, mode));
      }
      return businessMemoryStudy(dated, base, xs => encodeLocal(modelRoot, xs), memoryTriggers);
    }
    if (methodsOnly === 'project-recall') {
      const { recallStudy } = await import('./meeting-project-recall.js');
      return recallStudy(sample, base);
    }
    if (methodsOnly === 'project-residual') {
      const { residualStudy } = await import('../../experiments/scope/meeting-project-residual.js');
      const { readLogic } = await import('../../experiments/scope/meeting-story-logic.js');
      const { readAlignmentRuns } = await import('../../experiments/scope/meeting-parallel-actions.js');
      const { nodes, edges } = await readLogic(db, ws, ids);
      return residualStudy(sample, base, { nodes, edges, records: await readAlignmentRuns(db, ws, ids) });
    }
    return languageStudy(sample, base);
  }
  if (methodsOnly === 'branch-subjects') {
    if (!validation || !timing) throw Error('branch subjects require validation');
    const { readLogic } = await import('../../experiments/scope/meeting-story-logic.js');
    const { readStageEndpoints } = await import('../../src/modules/content-library/index.js');
    const { readActionAnchors } = await import('../../src/modules/meeting-notes/scope/actionSources.js');
    const { branchStudy, readReservations, readAbout } = await import('../../experiments/scope/meeting-branch-subjects.js');
    const { nodes, edges } = await readLogic(db, ws, ids);
    const days = new Map(input.map(d => [d.id, d.date?.slice(0, 10) ?? '']));
    const cohort = {
      workspace: ws, runs: timing.finished,
      docs: docs.map(d => ({ ...d, workspace: ws, day: days.get(d.id) ?? '' })),
    };
    return branchStudy({
      ...cohort, catalog: scopes.map(s => ({ ...s, workspace: ws })), deny,
      facts: await readStageEndpoints(db, ws, ids), anchors: await readActionAnchors(db, ws, ids),
      reservations: await readReservations(db, ws), about: await readAbout(db, ws, ids),
    }, { ...cohort, nodes, edges }, base, refs);
  }
  if (methodsOnly === 'role-evidence') {
    if (!validation || !timing) throw Error('role evidence requires validation');
    const { readRoster, roleStudy } = await import('./meeting-role-evidence.js');
    const { readActionAnchors } = await import('../../src/modules/meeting-notes/scope/actionSources.js');
    return roleStudy({
      workspace: ws, docs: docs.map(d => ({ ...d, workspace: ws })),
      catalog: scopes.map(s => ({ ...s, workspace: ws })), deny, refs, base,
      finished: timing.finished, anchors: await readActionAnchors(db, ws, ids),
      ...await readRoster(db, ws, ids),
    });
  }
  if (methodsOnly === 'story-logic') {
    if (!validation) throw Error('story logic requires validation');
    const { readLogic, logicStudy } = await import('../../experiments/scope/meeting-story-logic.js');
    const { nodes, edges, tensions } = await readLogic(db, ws, ids);
    const { readAttendance } = await import('./meeting-role-evidence.js');
    const bindings = await readAttendance(db, ws, ids);
    const days = new Map(input.map(d => [d.id, d.date?.slice(0, 10) ?? '']));
    const { readAlignmentRuns } = await import('../../experiments/scope/meeting-parallel-actions.js');
    return logicStudy({
      workspace: ws, nodes, edges, runs: new Map(),
      docs: docs.map(d => ({ ...d, workspace: ws, day: days.get(d.id) ?? '' })),
    }, tensions, { bindings, refs, deny }, await readAlignmentRuns(db, ws, ids));
  }
  if (methodsOnly === 'evolution' || methodsOnly === 'parallel-actions') {
    if (!validation) throw Error('evolution requires validation');
    if (!timing) throw Error('missing evidence clock');
    const { readActionAnchors } = await import('../../src/modules/meeting-notes/scope/actionSources.js');
    const { readEvolution, evolutionStudy } = await import('./meeting-evolution.js');
    const days = new Map(input.map(d => [d.id, d.date?.slice(0, 10) ?? '']));
    const cohort = {
      workspace: ws, docs: docs.map(d => ({ ...d, workspace: ws, day: days.get(d.id) ?? '' })),
      catalog: scopes.map(s => ({ ...s, workspace: ws })), deny, refs,
      runs: timing.finished,
      base, isolated, isolatedFirst,
      anchors: await readActionAnchors(db, ws, ids),
      ...await readEvolution(db, ws, ids),
    };
    if (methodsOnly === 'evolution') return evolutionStudy(cohort);
    if (!modelRoot) throw Error('parallel actions require an offline encoder');
    const { actionVectors, parallelStudy, readAlignmentRuns } = await import('../../experiments/scope/meeting-parallel-actions.js');
    const records = await readAlignmentRuns(db, ws, ids);
    const vectors = await actionVectors(ws, cohort.docs, cohort.anchors, xs => encodeLocal(modelRoot, xs));
    return parallelStudy({ ...cohort, records }, vectors);
  }
  if (methodsOnly === 'captured') {
    if (!validation) throw Error('stage snapshots require validation');
    const { readCaptured, captureStudy } = await import('../../experiments/scope/meeting-captured.js');
    return captureStudy({
      workspace: ws, docs: docs.map(d => ({ ...d, workspace: ws })),
      catalog: scopes.map(s => ({ ...s, workspace: ws })), deny, refs,
      records: await readCaptured(db, ws, ids),
    });
  }
  if (methodsOnly === 'mandate-proof') {
    if (!validation) throw Error('mandate proof requires validation');
    const { readFirstRun } = await import('./meeting-first-run.js');
    const { mandateStudy } = await import('../../experiments/scope/meeting-mandate-proof.js');
    const { readActionAnchors } = await import('../../src/modules/meeting-notes/scope/actionSources.js');
    const { readAgendaClaims } = await import('./scope/commissionRoles.js');
    return mandateStudy({
      workspace: ws, docs: docs.map(d => ({ ...d, workspace: ws })),
      catalog: scopes.map(s => ({ ...s, workspace: ws })), deny, refs,
      runs: await readFirstRun(db, ws, ids),
      anchors: await readActionAnchors(db, ws, ids),
      claims: await readAgendaClaims(db, ws, ids, true),
    });
  }
  if (methodsOnly === 'obligations') {
    if (!validation) throw Error('obligations require validation');
    const { readFirstRun, readChanges, obligationStudy } = await import('./meeting-first-run.js');
    return obligationStudy({
      workspace: ws, docs: docs.map(d => ({ ...d, workspace: ws })),
      catalog: scopes.map(s => ({ ...s, workspace: ws })), deny, refs,
      days: new Map(input.map(d => [d.id, d.date?.slice(0, 10) ?? ''])),
      runs: await readFirstRun(db, ws, ids),
      ...await readChanges(db, ws, ids),
    });
  }
  if (methodsOnly === 'party-ledger') {
    if (!validation) throw Error('party ledger requires validation');
    const { readTypedMeetingSubjects } = await import('../../src/modules/content-library/index.js');
    const { partyStudy } = await import('../../experiments/scope/meeting-party.js');
    return partyStudy({
      workspace: ws, docs: docs.map(d => ({ ...d, workspace: ws })),
      catalog: [...scopes, ...blocked.filter(r => r.role === 'client').map((r,i) =>
        ({ id: 'blocked:' + i, name: r.name, kind: 'client' as const, status: 'blocked' }))].map(s => ({ ...s, workspace: ws })),
      subjects: await readTypedMeetingSubjects(db, ws, ids), base, deny, refs,
    });
  }
  const dialogueSubjects = async () => {
    const { readTypedMeetingSubjects } = await import('../../src/modules/content-library/index.js');
    const { readScopeDiscovery } = await import('../../src/modules/meeting-notes/scope/scopeDiscovery.js');
    return readScopeDiscovery(db, ws, docs, await readTypedMeetingSubjects(db, ws, ids));
  };
  if (methodsOnly === 'directory' || methodsOnly === 'directory-check' || methodsOnly === 'name-check') {
    if (!validation || !modelRoot) throw Error('directory requires validation and offline model');
    const { directoryStudy, directoryCheck } = await import('../../experiments/scope/meeting-model-directory.js');
    const { localEvidenceJudge } = await import('./scope-judgment.js');
    const batch = {
      workspace: ws, docs: docs.map(d => ({ ...d, workspace: ws })),
      catalog: scopes.map(s => ({ ...s, workspace: ws })), refs, deny, roots: new Set<string>(), baseline: base,
    };
    if (methodsOnly === 'directory')
      return directoryStudy(batch, cases => localEvidenceJudge(modelRoot, cases, 'directory'));
    const names = methodsOnly === 'name-check';
    return directoryCheck(batch, cases => localEvidenceJudge(modelRoot, cases, names ? 'directory-name' : 'directory'), names);
  }
  if (methodsOnly === 'work-cases' || methodsOnly === 'work-review' || methodsOnly === 'project-ledger') {
    if (!validation || !modelRoot) throw Error('work cases require validation and local encoder');
    const { workCaseStudy } = await import('../../experiments/scope/meeting-work-cases.js');
    const { readStagePool, verifiedEdges } = await import('../../experiments/scope/meeting-recall-input.js');
    const rows = await readStagePool(db, ws, ids);
    const written = new Map(rows.filter(r => r.staged).map(r => ['mn.' + r.kind + ':' + r.id, r.at]));
    const sample = docs.map(d => ({ ...d, workspace: ws }));
    if (methodsOnly === 'project-ledger') {
      const { ledgerStudy } = await import('../../experiments/scope/meeting-ledger.js');
      const { workEvidence } = await import('../../src/modules/meeting-notes/scope/stageWork.js');
      // A reservation is not an observation. Undated legacy batches remain
      // usable on backfill only, after readGrowthInputs has rechecked the sample.
      const { readEvidenceClock } = await import('./meeting-role-evidence.js');
      const { namesAt } = await readEvidenceClock(db, ws, ids);
      const seeds = sample.flatMap(d => {
        const at = namesAt.get(d.id) ?? null;
        const names = input.find(m => m.id === d.id)?.names ?? [];
        return names.filter(n => n.kind === 'project' && !banned(n)).flatMap(n =>
          workEvidence(d).filter(f => f.kind !== 'excerpt' && f.quote.includes(n.name)).map(f =>
            ({ workspace: ws, meeting: d.id, key: f.key, name: n.name, at })));
      });
      return ledgerStudy({ workspace: ws, docs: sample, seeds,
        catalog: scopes.map(s => ({ ...s, workspace: ws })), refs, deny, written,
      }, xs => encodeLocal(modelRoot, xs));
    }
    if (methodsOnly === 'work-review') {
      const { reviewStudy } = await import('../../experiments/scope/meeting-review.js');
      return reviewStudy({
        workspace: ws, docs: sample, base, isolated,
        catalog: scopes.map(s => ({ ...s, workspace: ws })), refs, deny, written,
      }, xs => encodeLocal(modelRoot, xs));
    }
    const links = verifiedEdges(ws, sample, {
      days: new Map(input.map(m => [m.id, m.date?.slice(0, 10) ?? ''])),
      edges: Array.from(facts.values()).flatMap(t => t.edges),
    }).map(e => ({workspace: ws, meeting: e.meeting, prior: e.prior, target: e.target}));
    return workCaseStudy({
      workspace: ws, docs: sample, links,
      catalog: scopes.map(s => ({ ...s, workspace: ws })), refs, deny, written,
    }, xs => encodeLocal(modelRoot, xs));
  }
  if (methodsOnly === 'stage-recall') {
    if (!validation) throw Error('stage recall requires validation');
    const { auditRecall } = await import('../../experiments/scope/meeting-recall-input.js');
    return auditRecall(db, {
      workspace: ws, docs: docs.map(d => ({ ...d, workspace: ws })),
      catalog: scopes.map(s => ({ ...s, workspace: ws })), refs, deny, roots: new Set<string>(),
      context: {
        days: new Map(input.map((m) => [m.id, m.date?.slice(0, 10) ?? ''])),
        edges: Array.from(facts.values()).flatMap((t) => t.edges),
      },
    });
  }
  if (methodsOnly === 'stack') {
    if (!validation || !modelRoot) throw Error('stack requires validation and a local encoder');
    const { compareStack } = await import('../../experiments/scope/meeting-stack-input.js');
    return compareStack(db, {
      workspace: ws, docs, catalog: scopes, deny, refs, base,
      days: new Map(input.map((m) => [m.id, m.date?.slice(0, 10) ?? ''])),
      edges: Array.from(facts.values()).flatMap((t) => t.edges),
    }, (xs) => encodeLocal(modelRoot, xs));
  }
  if (methodsOnly === 'archive' || methodsOnly === 'intent' || methodsOnly === 'search') {
    if (!validation) throw Error('decision replay requires validation');
    const { studyIntent } = await import('../../experiments/scope/meeting-intent.js');
    const { readCorrections } = await import('../../experiments/scope/meeting-corrections.js');
    const { readActionAnchors } = await import('../../src/modules/meeting-notes/scope/actionSources.js');
    const shared = {
      workspace: ws,
      docs: docs.map((d) => ({ ...d, workspace: ws })),
      catalog: scopes.map((s) => ({ ...s, workspace: ws })),
      anchors: await readActionAnchors(db, ws, ids),
      edges: Array.from(facts.values()).flatMap((t) => t.edges),
      refs,
      deny,
      covered: coverage,
    };
    if (methodsOnly === 'archive') {
      const { readWorkLinks, readRelationNetwork, replayWorkArchive } = await import('../../experiments/scope/meeting-work-archive.js');
      const days = new Map(input.map((d) => [d.id, d.date?.slice(0, 10) ?? '']));
      return replayWorkArchive({
        ...shared,
        docs: shared.docs.map((d) => ({ ...d, day: days.get(d.id) ?? '' })),
        edges: await readWorkLinks(db, ws, ids),
        network: await readRelationNetwork(db, ws, ids),
      });
    }
    if (!modelRoot) throw Error('decision replay requires a local encoder');
    if (methodsOnly === 'search') {
      const { replayDecisionSearch } = await import('../../experiments/scope/meeting-decision-search.js');
      return replayDecisionSearch(shared, (xs) => encodeLocal(modelRoot, xs));
    }
    const agenda = await db.query(
      `SELECT workspace_id::text AS workspace,meeting_id::text AS meeting,title,quote,anchor_turns AS turns
      FROM mn_agenda_items WHERE workspace_id=$1 AND meeting_id::text=ANY($2::text[]) AND source='staged' ORDER BY meeting_id,ord,id`,
      [ws, ids],
    );
    return studyIntent(
      {
        ...shared,
        agenda: agenda.rows,
        corrections: () => readCorrections(db, ws, ids),
      },
      (xs) => encodeLocal(modelRoot, xs),
    );
  }
  if (methodsOnly === 'transfer') {
    if (!validation) throw Error('source transfer requires validation');
    const { sourceTransfer } = await import('../../experiments/scope/meeting-source-transfer.js');
    const { readActionAnchors } = await import('../../src/modules/meeting-notes/scope/actionSources.js');
    const { protectedNames } = await dialogueSubjects();
    const days = new Map(input.map((d) => [d.id, d.date?.slice(0, 10) ?? '']));
    return sourceTransfer({
      workspace: ws,
      docs: docs.map((d) => ({ ...d, workspace: ws, day: days.get(d.id) ?? '' })),
      catalog: scopes.map((s) => ({ ...s, workspace: ws })),
      protectedNames,
      refs,
      deny,
      covered: coverage,
      anchors: await readActionAnchors(db, ws, ids),
      edges: Array.from(facts.values()).flatMap((t) => t.edges),
    });
  }
  if (
    methodsOnly === 'responsibility' ||
    methodsOnly === 'charters' ||
    methodsOnly === 'pairs' ||
    methodsOnly === 'evidence' ||
    methodsOnly === 'forecast'
  ) {
    if (!modelRoot) throw Error('supply a local model directory');
    const { readActionAnchors } = await import('../../src/modules/meeting-notes/scope/actionSources.js');
    const { rosterForBusiness } = await import('./scope/rosterForBusiness.js');
    const visible = (await rosterForBusiness(db, ws, docs)).docs.map((d) => ({ ...d, workspace: ws }));
    const anchors = await readActionAnchors(db, ws, ids);
    const catalog = scopes.map((s) => ({ ...s, workspace: ws }));
    if (methodsOnly === 'pairs') {
      if (!validation) throw Error('party pairs require validation');
      const { studyParties, partyDecisions } = await import('../../experiments/scope/meeting-party-pairs.js');
      const { protectedNames } = await dialogueSubjects();
      const rows = {
        workspace: ws,
        docs: visible,
        catalog,
        protectedNames,
        anchors,
        refs,
        reviews: () => partyDecisions(db, ws, ids),
        deny,
        covered: coverage,
      };
      const result = await studyParties(rows, (xs) => localEvidenceJudge(modelRoot, xs, 'party-role'));
      const { readCorrections, studyCorrections, blindCorrections } = await import(
        '../../experiments/scope/meeting-corrections.js'
      );
      const edits = await readCorrections(db, ws, ids);
      const choices = await blindCorrections(rows, edits, (xs) =>
        localEvidenceJudge(modelRoot, xs, 'correction'),
      );
      return { ...result, corrections: studyCorrections(rows, edits), choices };
    }
    if (methodsOnly === 'forecast') {
      if (!validation || !attributionRoot) throw Error('forecast requires validation and offline judge');
      const { studyWork } = await import('../../experiments/scope/meeting-work-forecast.js');
      const days = new Map(input.map((d) => [d.id, d.date?.slice(0, 10) ?? '']));
      return studyWork(
        {
          workspace: ws,
          docs: visible.map((d) => ({ ...d, day: days.get(d.id) ?? '' })),
          anchors,
          edges: visible.flatMap((d) => facts.get(d.id)?.edges ?? []),
          names: catalog
            .filter((s) => s.kind === 'project' && s.status === 'active')
            .flatMap((s) => [s.name, ...(s.aliases ?? [])]),
          refs,
          deny,
        },
        (xs) => encodeLocal(modelRoot, xs),
        (xs) => localEvidenceJudge(attributionRoot, xs, 'advance'),
      );
    }
    if (methodsOnly === 'evidence') {
      const { readBoundaryReviews } = await import('../../experiments/scope/meeting-boundaries.js');
      const { evidenceStudy } = await import('../../experiments/scope/meeting-evidence-study.js');
      return evidenceStudy(
        {
          workspace: ws,
          docs: visible,
          catalog,
          anchors,
          deny,
          refs,
          covered: coverage,
          reviews: await readBoundaryReviews(db, ws, ids),
        },
        (xs) => localEvidenceJudge(modelRoot, xs, 'delivery'),
      );
    }
    const { protectedNames } = await dialogueSubjects();
    const { matchResponsibilities } = await import(
      '../../experiments/scope/models/responsibilityMatch.js'
    );
    const frozen = await matchResponsibilities(
      ws,
      visible,
      catalog,
      anchors,
      deny,
      (xs) => encodeLocal(modelRoot, xs),
      protectedNames,
    );
    if (methodsOnly === 'charters') {
      const { matchCharters } = await import('../../experiments/scope/models/projectCharters.js');
      const { charterReport } = await import('../../experiments/scope/meeting-charters.js');
      const versions = await db.query(
        `SELECT id,to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"
        FROM mn_scopes WHERE workspace_id=$1 AND status='active' AND kind='project'`,
        [ws],
      );
      const updated = new Map(versions.rows.map((r) => [r.id, r.updatedAt]));
      const versioned = catalog.map((s) => ({ ...s, updatedAt: updated.get(s.id) }));
      const result = matchCharters(ws, visible, versioned, anchors, deny, protectedNames);
      return charterReport(ws, visible, versioned, deny, coverage, result, frozen, refs, holdout);
    }
    const { responsibilityReport } = await import('../../experiments/scope/meeting-responsibility.js');
    const { readBoundaryReviews } = await import('../../experiments/scope/meeting-boundaries.js');
    return responsibilityReport(
      ws,
      visible,
      scopes,
      deny,
      coverage,
      frozen,
      refs,
      holdout,
      await readBoundaryReviews(db, ws, ids),
    );
  }
  if (methodsOnly === 'affinity') {
    if (!modelRoot) throw Error('affinity requires offline encoder');
    const { readActionAnchors } = await import('../../src/modules/meeting-notes/scope/actionSources.js');
    const { projectAffinity } = await import('../../experiments/scope/models/projectAffinity.js');
    const { readBoundaryReviews } = await import('../../experiments/scope/meeting-boundaries.js');
    const { protectedNames } = await dialogueSubjects();
    const hierarchy = await db.query(
      'SELECT id,parent_scope_id AS parent FROM mn_scopes WHERE workspace_id=$1 AND kind=$2 AND status=$3',
      [ws, 'project', 'active'],
    );
    const catalog = scopes.map((s) => ({
      ...s,
      workspace: ws,
      parent: hierarchy.rows.find((r) => r.id === s.id)?.parent,
    }));
    const visible = docs.map((d) => ({ ...d, workspace: ws }));
    const frozen = await projectAffinity(
      ws,
      visible,
      catalog,
      await readActionAnchors(db, ws, ids),
      deny,
      (xs) => encodeLocal(modelRoot, xs),
      protectedNames,
    );
    const { affinityReport } = await import('../../experiments/scope/meeting-affinity.js');
    return affinityReport(
      ws,
      visible,
      catalog,
      protectedNames,
      deny,
      coverage,
      frozen,
      refs,
      await readBoundaryReviews(db, ws, ids),
      holdout,
    );
  }
  if (methodsOnly === 'reach') {
    const { readActionAnchors } = await import('../../src/modules/meeting-notes/scope/actionSources.js');
    const { reachReport } = await import('../../experiments/scope/meeting-dialogue.js');
    const { claims, protectedNames } = await dialogueSubjects();
    return reachReport(
      ws,
      docs.map((d) => ({ ...d, workspace: ws })),
      await readActionAnchors(db, ws, ids),
      claims,
      protectedNames,
      scopes,
      deny,
      coverage,
      refs,
    );
  }
  if (methodsOnly === 'turns') {
    if (!modelRoot) throw Error('turn recovery requires offline encoder');
    const { reviewTurnRecovery } = await import('../../experiments/scope/meeting-turns.js');
    const { readActionAnchors } = await import('../../src/modules/meeting-notes/scope/actionSources.js');
    const anchors = await readActionAnchors(db, ws, ids);
    const run = (sample: string[]) =>
      reviewTurnRecovery(
        ws,
        docs.filter((d) => sample.includes(d.id)).map((d) => ({ ...d, workspace: ws })),
        anchors,
        (xs) => encodeLocal(modelRoot, xs),
      );
    return { all: await run(ids), held: await run(holdout) };
  }
  if (methodsOnly === 'formation' || methodsOnly === 'dialogue') {
    if (!modelRoot || !attributionRoot) throw Error('formation requires offline models');
    const { formProjects } = await import('../../experiments/scope/models/projectFormation.js');
    const { readActionAnchors } = await import('../../src/modules/meeting-notes/scope/actionSources.js');
    const { rosterForBusiness } = await import('./scope/rosterForBusiness.js');
    const visible = (await rosterForBusiness(db, ws, docs)).docs.map((d) => ({ ...d, workspace: ws }));
    const anchors = await readActionAnchors(db, ws, ids);
    const frozen = await formProjects(
      ws,
      visible,
      anchors,
      (xs) => encodeLocal(modelRoot, xs),
      (xs, mode) => localEvidenceJudge(attributionRoot, xs, mode),
    );
    if (methodsOnly === 'dialogue') {
      const { dialogueRoles } = await import('../../experiments/scope/models/dialogueRoles.js');
      const { dialogueReport } = await import('../../experiments/scope/meeting-dialogue.js');
      const { claims, protectedNames } = await dialogueSubjects();
      const evidence = await dialogueRoles(ws, visible, anchors, claims, protectedNames, (xs, mode) =>
        localEvidenceJudge(attributionRoot, xs, mode),
      );
      return dialogueReport(ws, visible, scopes, deny, evidence, frozen, coverage, refs, holdout);
    }
    const { formationReport } = await import('../../experiments/scope/meeting-formation.js');
    return formationReport(frozen, visible, scopes, refs, deny, holdout);
  }
  if (methodsOnly === 'contrast') {
    const { contrastStability } = await import('../../experiments/scope/meeting-contrast.js');
    const { buildProjectCards } = await import('./scope/projectCards.js');
    const { indexDefinitions } = await import('./scope/projectDefinitions.js');
    const { readScopeDiscovery } = await import('../../src/modules/meeting-notes/scope/scopeDiscovery.js');
    const { rosterForBusiness } = await import('./scope/rosterForBusiness.js');
    const { protectedNames } = await readScopeDiscovery(db, ws, docs, []);
    const visible = (await rosterForBusiness(db, ws, docs)).docs.map((d) => ({ ...d, workspace: ws }));
    // Contrast only consumes grounded terms and identities. No vector scores are read.
    const termsOnly = async (texts: string[]) => texts.map(() => []);
    const cards = await buildProjectCards(ws, visible, scopes, deny, protectedNames, termsOnly);
    const index = await indexDefinitions(ws, cards, visible, scopes, termsOnly, true);
    const run = (sample: string[]) => contrastStability(ws, index, scopes, deny, refs, sample);
    return { all: run(ids), holdout: run(holdout) };
  }
  if (methodsOnly) {
    if (!modelRoot) throw Error('missing local model');
    const { compareMethods } = await import('../../experiments/scope/meeting-methods.js');
    const { readScopeDiscovery } = await import('../../src/modules/meeting-notes/scope/scopeDiscovery.js');
    const { protectedNames } = await readScopeDiscovery(db, ws, docs, []);
    if (methodsOnly === 'neighbors') {
      const { buildProjectCards, findProjectNeighbors } = await import(
        './scope/projectCards.js'
      );
      const { rosterForBusiness } = await import(
        './scope/rosterForBusiness.js'
      );
      const { indexDefinitions } = await import(
        './scope/projectDefinitions.js'
      );
      const { projectSupport, definitionInventory } = await import('./meeting-definitions.js');
      const { projectNeighborhood, projectInventory } = await import('./meeting-project-cards.js');
      const cards = await buildProjectCards(
        ws,
        docs.map((d) => ({ ...d, workspace: ws })),
        scopes,
        deny,
        protectedNames,
        (x) => encodeLocal(modelRoot, x),
      );
      const roster = await rosterForBusiness(db, ws, docs);
      const index = await indexDefinitions(
        ws,
        cards,
        roster.docs.map((d) => ({ ...d, workspace: ws })),
        scopes,
        (x) => encodeLocal(modelRoot, x),
        worklines,
      );
      const { projectWorklines } = await import('./scope/projectWorklines.js');
      const { lineReport } = await import('./meeting-worklines.js');
      const active = new Set(
        scopes.filter((s) => s.kind === 'project' && s.status === 'active').map((s) => s.id),
      );
      const parents = new Map<string, string>();
      const { clientAudit } = await import('./meeting-commissions.js');
      const related = new Map<string, string>();
      const links = await db.query(
        "SELECT id,parent_scope_id FROM mn_scopes WHERE workspace_id=$1 AND kind IN ('project','client') AND status='active' AND parent_scope_id IS NOT NULL",
        [ws],
      );
      for (const l of links.rows) {
        related.set(l.id, l.parent_scope_id);
        if (active.has(l.id) && active.has(l.parent_scope_id)) parents.set(l.id, l.parent_scope_id);
      }
      const { discoverAtArrival } = await import('./meeting-origins.js');
      const { readTypedMeetingSubjects } = await import('../../src/modules/content-library/index.js');
      const { claims, reserved } = await readScopeDiscovery(
        db,
        ws,
        docs,
        await readTypedMeetingSubjects(db, ws, ids),
      );
      const births = discoverAtArrival(ws, docs, scopes, claims, protectedNames, refs, deny);
      const branches = hierarchy
        ? await (async () => {
            const { clientTree } = await import('./scope/clientHierarchy.js');
            const { branchAudit } = await import('./meeting-hierarchy.js');
            return branchAudit(
              ws,
              clientTree(scopes, related),
              scopes,
              roster.docs.map((d) => ({ ...d, workspace: ws })),
              claims,
              reserved,
            );
          })()
        : undefined;
      const { projectSeeds } = await import('../../experiments/scope/models/projectSeeds.js');
      const { seedReport } = await import('../../experiments/scope/meeting-seeds.js');
      const measure = (first: boolean) => {
        const frozen = findProjectNeighbors(cards, first);
        const seeds = worklines ? projectSeeds(index, first) : undefined;
        return {
          ...(seeds
            ? {
                lines: lineReport(projectWorklines(index, first, history, testIds), refs, deny, ids),
                seeds: seedReport(seeds, ids, refs, deny, scopes),
                heldSeeds: seedReport(seeds, holdout, refs, deny, scopes),
              }
            : {}),
          support: projectSupport(cards, refs, deny, ids, first),
          all: projectNeighborhood(frozen, refs, deny, ids, parents),
          holdout: projectNeighborhood(frozen, refs, deny, holdout, parents),
        };
      };
      return {
        methods: {
          births,
          branches,
          clientDirectory: clientAudit(scopes, protectedNames, related, refs, deny, ids),
          inventory: projectInventory(cards, scopes),
          definitions: definitionInventory(index, scopes),
          first: measure(true),
          back: measure(false),
        },
      };
    }
    if (methodsOnly === 'three') {
      const { comparePasses } = await import('../../experiments/scope/meeting-three-pass.js');
      return {
        methods: await comparePasses(
          ws,
          docs.map((d) => ({ ...d, workspace: ws })),
          scopes,
          deny,
          protectedNames,
          refs,
          holdout,
          (texts) => encodeLocal(modelRoot, texts),
          [...testIds],
        ),
      };
    }
    return {
      methods: await compareMethods(
        ws,
        docs.map((d) => ({ ...d, workspace: ws })),
        scopes,
        refs,
        deny,
        holdout,
        (texts) => encodeLocal(modelRoot, texts),
        protectedNames,
        [...testIds],
      ),
    };
  }
  if (localJudge) {
    if (!modelRoot) throw Error('missing local model');
    const { judge, summarizeJudgments } = await import('./scope-judgment.js');
    const catalog = scopes.filter((s) => s.status === 'active').sort((a, b) => a.id.localeCompare(b.id));
    const sample = validation ? batches.slice(5).flat() : diagnostic;
    const predictions = await judge(
      modelRoot,
      docs.filter((d) => sample.includes(d.id)),
      catalog,
      deny,
    );
    return { suggestions: summarizeJudgments(predictions, catalog, refs) };
  }
  const projectScopes = scopes.filter((t) => t.kind === 'project' && t.status === 'active');
  const vectors = modelRoot
    ? await encodeLocal(modelRoot, [
        ...input.map((m) => m.text),
        ...projectScopes.map((s) => s.name + ' ' + (s.description ?? '')),
      ])
    : [];
  const labels = projectScopes.map((s, i) => ({
    id: s.id,
    workspace: ws,
    vector: vectors[input.length + i]?.[0] ?? [],
  }));
  const corpus = input.map((m, i) => ({
    workspace: ws,
    id: m.id,
    when: m.ingestedAt ?? '',
    parts: vectors[i] ?? [],
    fingerprint: family(m),
  }));
  const examples = history
    .filter((h) => h.kind === 'project')
    .flatMap((h) => corpus.filter((c) => c.id === h.meetingId).map((c) => ({ ...c, ...h })));
  function recall(first: boolean) {
    return new Map(
      corpus.map((c, i) => {
        const profiles = labels.map((l, j) => ({
          ...l,
          mentions: norm(input[i].text).split(norm(projectScopes[j].name)).length - 1,
        }));
        const guess = semanticProject(
          c,
          first ? examples : [],
          projectScopes.map((s) => s.id),
          profiles,
        );
        return [c.id, guess] as const;
      }),
    );
  }
  const ranked = recall(true),
    cold = recall(false);
  const agendas = await readProjectAgendas(db, ws, input);
  // Reuse the same visible rows. Recompute aliases and profiles at each arrival.
  const cache = new Map<string, { rows: any[] }>();
  const snapshot = {
    query: async (sql: string, args?: unknown[]) => {
      if (!cache.has(sql)) cache.set(sql, await db.query(sql, args));
      return cache.get(sql)!;
    },
  };
  const { profiles } = await readGrowthInputs(snapshot, ws, null, new Set(ids));
  const arrivalLegacy = new Map<string, ReturnType<typeof planTags>>();
  for (const target of input) {
    const visible = new Set(
      input
        .filter(
          (m) =>
            m.id === target.id || (m.ingestedAt && target.ingestedAt && m.ingestedAt < target.ingestedAt),
        )
        .map((m) => m.id),
    );
    const prefix = await readGrowthInputs(snapshot, ws, null, visible);
    const candidates = planTags(prefix.meetings, prefix.profiles, scopes, [], agendas);
    arrivalLegacy.set(
      target.id,
      candidates.filter((t) => !banned(t) && t.meetings.includes(target.id)),
    );
  }
  const legacy = planTags(input, profiles, scopes, [], agendas).filter((t) => !banned(t));
  const legacyTags = (id: string, first: boolean) => {
    const target = input.find((p) => p.id === id)!;
    return (first ? arrivalLegacy.get(id)! : legacy).filter((t) => {
      if (!t.meetings.includes(id) || deny.has(id + ':' + t.id)) return false;
      if (t.id) return true;
      return input.some(
        (p) =>
          t.meetings.includes(p.id) &&
          family(p) !== family(target) &&
          (!first || (p.ingestedAt && target.ingestedAt && p.ingestedAt < target.ingestedAt)),
      );
    });
  };
  const report = businessReport(docs, scopes, refs, history, ranked, cold, legacyTags);
  const grounded = docs.filter((m) =>
    scopes.some(
      (s) =>
        s.status === 'active' &&
        !deny.has(m.id + ':' + s.id) &&
        [s.name, ...(s.aliases ?? [])].some((a) => a.length >= 2 && norm(m.text).includes(norm(a))),
    ),
  );
  const withTasks = grounded.filter((m) => m.nodes.some((n) => n.kind === 'mn.commitment' && n.actor));
  const first = businessPlan(docs, scopes, history, deny, ranked);
  const back = businessPlan(docs, scopes, [], deny, cold);
  if (profileMode) {
    const evaluation = await learnFromFeedback(
      db,
      ws,
      docs,
      scopes,
      training,
      history,
      deny,
      ranked,
      cold,
      subjectMode,
    );
    if (continuityMode && !modelRoot) throw Error('missing local model');
    const tasks = continuityMode
      ? await replayTasks(
          modelRoot!,
          ws,
          evaluation.rosterDocs,
          scopes,
          deny,
          history,
          corpus,
          evaluation.subjectArrival,
          evaluation.subjectCold,
        )
      : undefined;
    const growth = discoveryMode
      ? await replayDiscovery(db, ws, evaluation.rosterDocs, scopes, roleRoot, deliveryRoot, deny)
      : undefined;
    const visibleDocs = evaluation.rosterDocs.map((m) => ({ ...m, workspace: ws }));
    const briefs =
      briefRoot && growth
        ? await businessBriefs(ws, visibleDocs, (cases) => localEvidenceJudge(briefRoot, cases, 'brief'))
        : undefined;
    const speech =
      speechRoot && growth
        ? await spokenParties(ws, visibleDocs, scopes, deny, growth.work.protectedNames, (cases) =>
            localEvidenceJudge(speechRoot, cases, 'speech'),
          )
        : undefined;
    const verdicts =
      attributionRoot && growth && modelRoot
        ? await (async () => {
            const { nominate } = await import('../../experiments/scope/meeting-three-pass.js');
            const { judgeAttribution, verifyPairs } = await import(
              './scope/attribution.js'
            );
            const names = growth.work.protectedNames;
            const { decisions } = await nominate(ws, visibleDocs, scopes, deny, names, (t) =>
              encodeLocal(modelRoot, t),
            );
            const nominated = decisions.map(({ d, project, client }) => ({
              ...d,
              candidates: [...project.catalogPool, ...client.catalogPool],
            }));
            const pairs = await verifyPairs(
              ws,
              nominated,
              scopes,
              deny,
              names,
              (x) => localEvidenceJudge(attributionRoot, x, 'pair'),
              (x) => localEvidenceJudge(attributionRoot, x, 'doubt'),
            );
            const letters = await judgeAttribution(ws, nominated, scopes, deny, names, (x) =>
              localEvidenceJudge(attributionRoot, x, 'attribution'),
            );
            return [...letters, ...pairs];
          })()
        : undefined;
    const cards =
      projectCards && growth && modelRoot
        ? await (async () => {
            const { buildProjectCards, applyProjectCards } = await import(
              './scope/projectCards.js'
            );
            const index = await buildProjectCards(
              ws,
              visibleDocs,
              scopes,
              deny,
              growth.work.protectedNames,
              (x) => encodeLocal(modelRoot, x),
            );
            const learned = definitions
              ? await (async () => {
                  const { indexDefinitions, defineProjects } = await import(
                    './scope/projectDefinitions.js'
                  );
                  const evidence = await indexDefinitions(
                    ws,
                    index,
                    visibleDocs,
                    scopes,
                    (x) => encodeLocal(modelRoot, x),
                    worklines,
                  );
                  const { projectWorklines } = await import(
                    './scope/projectWorklines.js'
                  );
                  return {
                    boundaryIndex: boundaries || timeline || dossiers || sources ? evidence : undefined,
                    lines: worklines
                      ? {
                          first: projectWorklines(evidence, true, history, testIds),
                          back: projectWorklines(evidence, false),
                        }
                      : undefined,
                    first: defineProjects(evidence, true, history, testIds),
                    back: defineProjects(evidence, false),
                  };
                })()
              : undefined;
            const roles = commissions
              ? await (async () => {
                  const { readAgendaClaims, commissionRoles } = await import(
                    './scope/commissionRoles.js'
                  );
                  const claims = await readAgendaClaims(
                    db,
                    ws,
                    visibleDocs.map((t) => t.id),
                  );
                  return commissionRoles(
                    ws,
                    visibleDocs,
                    scopes,
                    deny,
                    growth.work.protectedNames,
                    claims,
                    (x, mode) => localEvidenceJudge(speechRoot!, x, mode),
                  );
                })()
              : undefined;
            const clients = hierarchy
              ? await (async () => {
                  const { classifyClients } = await import(
                    './scope/clientHierarchy.js'
                  );
                  const { rows } = await db.query(
                    "SELECT id,parent_scope_id FROM mn_scopes WHERE workspace_id=$1 AND kind='client' AND parent_scope_id IS NOT NULL",
                    [ws],
                  );
                  return classifyClients(
                    ws,
                    visibleDocs,
                    scopes,
                    new Map(rows.map((t) => [t.id, t.parent_scope_id])),
                    deny,
                    growth.work.protectedNames,
                    (x) => localEvidenceJudge(speechRoot!, x, 'client'),
                  );
                })()
              : undefined;
            return {
              clients,
              roles,
              learned,
              first: applyProjectCards(index, true, history, testIds),
              back: applyProjectCards(index, false),
            };
          })()
        : undefined;
    const work =
      tasks && growth
        ? evaluateWork(
            ws,
            ids,
            growth.work,
            scopes,
            deny,
            tasks,
            report,
            refs,
            growth,
            evaluation.rosterDocs,
            [...facts.values()].flatMap((f) => f.edges),
            await indexExecution(ws, visibleDocs, (texts) => encodeLocal(modelRoot!, texts)),
            speech,
            briefs,
            verdicts,
            cards,
          )
        : undefined;
    const sequenceIndex = cards?.learned?.boundaryIndex;
    const sourcesFor =
      sources && sequenceIndex && work && speechRoot && growth
        ? await (
            await import('../../experiments/scope/meeting-sources.js')
          ).sourceReplay(
            db,
            ws,
            sequenceIndex,
            visibleDocs,
            scopes,
            deny,
            growth.work.protectedNames,
            refs,
            work.progressScore,
            (xs, mode) => localEvidenceJudge(speechRoot, xs, mode),
            forest,
            contrast,
          )
        : undefined;
    const dossierFor =
      dossiers && work && sequenceIndex && cards?.roles && speechRoot
        ? await (
            await import('../../experiments/scope/meeting-dossier.js')
          ).dossierReplay(
            ws,
            sequenceIndex,
            visibleDocs,
            scopes,
            deny,
            cards.roles.links,
            refs,
            work.progressScore,
            (xs, mode) => localEvidenceJudge(speechRoot, xs, mode),
          )
        : undefined;
    const timelineFor =
      timeline && work && sequenceIndex && speechRoot
        ? await (async () => {
            const { timelineReplay } = await import('../../experiments/scope/meeting-timeline.js');
            return timelineReplay(
              db,
              ws,
              sequenceIndex,
              visibleDocs,
              scopes,
              refs,
              deny,
              work.progressScore,
              (xs) => localEvidenceJudge(speechRoot, xs, 'milestone'),
            );
          })()
        : undefined;
    const boundariesFor =
      boundaries && work && cards?.learned?.boundaryIndex
        ? await (async () => {
            const { boundaryReplay } = await import('../../experiments/scope/meeting-boundaries.js');
            return boundaryReplay(
              db,
              ws,
              cards.learned!.boundaryIndex!,
              scopes,
              refs,
              deny,
              testIds,
              new Set(holdout),
              work.progressScore,
              visibleDocs,
            );
          })()
        : undefined;
    const moves =
      progress && work && growth && speechRoot
        ? await (async () => {
            const { projectProgress } = await import(
              '../../experiments/scope/models/projectProgress.js'
            );
            const { progressReport } = await import('../../experiments/scope/meeting-progress.js');
            const open = visibleDocs.filter(
              (d) => !work.progressScore(true, [d.id]).covered || !work.progressScore(false, [d.id]).covered,
            );
            const results = await projectProgress(
              ws,
              open,
              scopes,
              deny,
              growth.work.protectedNames,
              (xs, mode) => localEvidenceJudge(speechRoot, xs, mode),
            );
            const phase = (sample: string[], first: boolean) =>
              progressReport(sample, results, first, refs, deny, (subset, extra) =>
                work.progressScore(first, subset, extra),
              );
            return (sample: string[]) => ({
              progressFirst: phase(sample, true),
              progressBack: phase(sample, false),
            });
          })()
        : undefined;
    const deliveries = (group: string[]) => {
      if (!tasks || !growth?.delivery || !growth.screened) return {};
      const test = (first: boolean, providerOnly: boolean) => {
        const pass = first ? tasks.arrival : tasks.cold;
        const links = deliveryChoices(growth.delivery!, providerOnly);
        const extra = providerOnly ? undefined : first ? growth.screened!.arrival : growth.screened!.backfill;
        return report(group, first, [...pass.choices, ...links], pass.ranks, extra);
      };
      return {
        providerFirst: test(true, true),
        providerBack: test(false, true),
        deliveryFirst: test(true, false),
        deliveryBack: test(false, false),
      };
    };
    const pairs = (group: string[]) => ({
      ...deliveries(group),
      ...moves?.(group),
      ...(sourcesFor ? { sources: sourcesFor(group) } : {}),
      ...(dossierFor ? { dossiers: dossierFor(group) } : {}),
      ...(timelineFor ? { timeline: timelineFor(group) } : {}),
      ...(boundariesFor ? { boundaries: boundariesFor(group) } : {}),
      ...work?.reports(group),
      ...(tasks && growth?.screened
        ? {
            roleFirst: report(
              group,
              true,
              tasks.arrival.choices,
              tasks.arrival.ranks,
              growth.screened.arrival,
            ),
            roleBack: report(group, false, tasks.cold.choices, tasks.cold.ranks, growth.screened.backfill),
          }
        : {}),
      ...(tasks && growth
        ? {
            growthFirst: report(group, true, tasks.arrival.choices, tasks.arrival.ranks, growth.arrival),
            growthBack: report(group, false, tasks.cold.choices, tasks.cold.ranks, growth.backfill),
          }
        : {}),
      ...(tasks
        ? {
            taskFirst: report(group, true, tasks.arrival.choices, tasks.arrival.ranks),
            taskBack: report(group, false, tasks.cold.choices, tasks.cold.ranks),
          }
        : {}),
      baseFirst: report(group, true, first),
      withProfiles: report(group, true, evaluation.arrival),
      baseBack: report(group, false, back),
      noLabels: report(group, false, evaluation.cold),
      ...(subjectMode
        ? {
            subjectFirst: report(group, true, evaluation.subjectArrival),
            subjectBack: report(group, false, evaluation.subjectCold),
          }
        : {}),
    });
    return {
      profiles: {
        ...evaluation.stats,
        ...(work ? { work: work.stats } : {}),
        ...(growth?.delivery
          ? {
              referenceAudit: referenceAudit(docs, refs, deny),
              deliveryAudit: deliveryAudit(growth.delivery, refs),
            }
          : {}),
        ...(growth?.hiddenScreened
          ? {
              roleStats: growth.roles,
              checkedFirst: scoreRediscovery(growth.hiddenScreened.arrival, scopes, refs, deny),
              checkedBack: scoreRediscovery(growth.hiddenScreened.backfill, scopes, refs, deny),
            }
          : {}),
        ...(growth
          ? {
              hiddenFirst: scoreRediscovery(growth.hidden.arrival, scopes, refs, deny),
              hiddenBack: scoreRediscovery(growth.hidden.backfill, scopes, refs, deny),
            }
          : {}),
        ...(tasks ? { firstTasks: tasks.arrival.stats, coldTasks: tasks.cold.stats } : {}),
        ...(subjectMode ? { reach: subjectReach(docs, scopes, refs, deny) } : {}),
      },
      all: pairs(ids),
      holdout: validation ? pairs(holdout) : undefined,
    };
  }
  const open = docs.filter((m) => !first.some((t) => t.meeting === m.id) && !legacyTags(m.id, true).length);
  const gaps = { noNodes: 0, noKnownObject: 0, noOwner: 0, other: 0 };
  for (const m of open) {
    if (!m.nodes.length) gaps.noNodes++;
    else if (!grounded.includes(m)) gaps.noKnownObject++;
    else if (!withTasks.includes(m)) gaps.noOwner++;
    else gaps.other++;
  }
  return {
    gaps,
    grounded: grounded.length,
    withTasks: withTasks.length,
    baseline: report(ids, false, []),
    baselineArrival: report(ids, true, []),
    arrival: report(ids, true, first),
    backfill: report(ids, false, back),
    diagnostic: report(diagnostic, true, first),
    holdout: validation ? report(holdout, true, first) : undefined,
    reasons: ['execution', 'continuation', 'history'].map((k) => first.filter((t) => t.reason === k).length),
  };
}
