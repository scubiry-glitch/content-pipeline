import { matchesOverflow } from '../runs/staged/actionOverflow.js';
import { evidenceSentence } from '../runs/staged/stageFactWork.js';
import { tokenized } from './projectAgenda.js';
import { generic } from './scopeEvidence.js';
import { veto } from './projectProof.js';
import { matchesAction } from '../runs/staged/actionVersion.js';
import type { StageRelation, StageEndpoint } from '../../content-library/index.js';
import { activityLocator } from './activityTurns.js';
import { eligibleSubject } from './scopeDiscovery.js';
import type { SuggestDb } from './suggestRepository.js';

export type ActionSource = {
  actionVersions?: unknown;
  workspace: string;
  meeting: string;
  runId: string;
  at: string;
  when: string;
  text: string;
  key: string;
  owner: string;
  task: string;
  quote: string;
  turns: number[];
  created: string;
  changed: string;
};
export type OrganizationAction = Pick<
  ActionSource,
  'workspace' | 'meeting' | 'at' | 'key' | 'task' | 'quote'
> & { entity: string; name: string };
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();

const responsibility = /^(?:负责|承诺|承担)/u;
const timing = /^(?:本周|下周|周[一二三四五六日]|今天|明天)/u;

// A title or attribution prefix is not a second piece of work.
export function responsibilityTask(a: OrganizationAction) {
  const clean = (s: string) => norm(s).replace(/[\p{P}\p{S}\s]/gu, '');
  return clean(a.task).replaceAll(clean(a.name), '').replace(timing, '').replace(responsibility, '');
}

// The action's owner and task can be separate fields. Require an explicit
// responsibility statement for the same work in both original records.
function separateOwner(a: ActionSource, f: StageRelation, e: StageEndpoint, turn: number, context: string) {
  const name = norm(a.owner),
    task = norm(a.task),
    quote = norm(a.quote);
  const verb = norm(f.predicate ?? ''),
    item = norm(f.object ?? '');
  if (
    name.length < 3 ||
    generic.test(name) ||
    !f.subjectEntityId ||
    f.subjectEntityId !== e.entity ||
    f.turns.length !== 1 ||
    f.turns[0] !== turn ||
    f.quote !== a.quote ||
    !verb ||
    !item ||
    !eligibleSubject(item, task, task) ||
    task === item ||
    item.includes(name) ||
    !task.endsWith(item) ||
    !tokenized(quote).has(name) ||
    !evidenceSentence(context, quote, true) ||
    norm(a.text.replace(/<!--[\s\S]*?(?:-->|$)/gu, ' '))
      .split(/[。!?;\n]/)
      .some(
        (line) => line.includes(name) && (veto.test(line) || /撤销|改由|取消|退出|终止|不再|转交/.test(line)),
      )
  )
    return false;
  const phrase = quote.replace(/[。.!]+$/u, '');
  if (!phrase.startsWith(name) || !phrase.endsWith(task) || phrase.includes(name, name.length)) return false;
  const tail = phrase.slice(name.length);
  // No other actor, request or reported speech may intervene between the
  // organization and its assignment. Keep dates separate from the work.
  const assignment = tail.replace(timing, '');
  return (
    responsibility.test(assignment) &&
    (assignment === verb + task ||
      (assignment === task && task.startsWith(verb) && verb.length < task.length))
  );
}

// Stage 1 and its rendered action item are one claim. A same-run subject
// fact identifies the organization; it cannot supply the owner by itself.
export function organizationActions(
  workspace: string,
  actions: ActionSource[],
  facts: StageRelation[],
  endpoints: StageEndpoint[],
): OrganizationAction[] {
  if (!workspace) return [];
  const byId = new Map(facts.filter((f) => f.workspaceId === workspace).map((f) => [f.id, f]));
  const locators = new Map<string, ReturnType<typeof activityLocator>>();
  return actions.flatMap((a) => {
    const { meeting, at, key, owner: name, task, quote } = a;
    if (
      a.workspace !== workspace ||
      !meeting ||
      !key ||
      !a.runId ||
      !a.when ||
      !a.created ||
      !a.changed ||
      !at ||
      a.created < a.when ||
      a.changed < a.created ||
      (a.actionVersions == null
        ? a.changed > at
        : !matchesAction(a, { ...a, statement: a.task, rawName: a.owner })) ||
      !a.text ||
      !name ||
      !task ||
      !quote ||
      !quote.includes(name) ||
      !a.text.includes(name)
    )
      return [];
    if (!locators.has(a.text)) locators.set(a.text, activityLocator(a.text));
    const locate = locators.get(a.text)!;
    const hit = locate(quote, a.turns);
    if (!hit || !eligibleSubject(name, hit.context, hit.context)) return [];
    const explicit = eligibleSubject(name, norm(task), task);
    const identities = new Set<string>();
    let subject = false;
    for (const e of endpoints) {
      if (
        e.workspaceId !== workspace ||
        e.meetingId !== meeting ||
        !e.entity ||
        !e.id ||
        norm(e.name) !== norm(name)
      )
        continue;
      const f = byId.get(e.id);
      if (
        !f ||
        f.meetingId !== meeting ||
        f.runId !== a.runId ||
        !f.createdAt ||
        f.createdAt < a.when ||
        f.createdAt > at ||
        f[e.side] !== e.name ||
        !f.quote ||
        f.quote !== e.quote
      )
        continue;
      const stored = e.side === 'subject' ? f.subjectEntityId : f.objectEntityId;
      if (
        (e.entityType !== 'company' && e.entityType !== 'organization') ||
        (stored != null && stored !== e.entity) ||
        e.createdAt !== f.createdAt ||
        !Array.isArray(e.turns) ||
        !Array.isArray(f.turns) ||
        e.turns.length !== f.turns.length ||
        e.turns.some((v, i) => v !== f.turns[i]) ||
        endpoints.filter(
          (x) => x.workspaceId === workspace && x.meetingId === meeting && x.id === e.id && x.side === e.side,
        ).length !== 1
      )
        return [];
      identities.add(e.entity);
      if (e.side !== 'subject') continue;
      const witness = locate(f.quote, f.turns);
      if (witness && (explicit || separateOwner(a, f, e, hit.turn, hit.context))) subject = true;
    }
    if (!subject || identities.size !== 1) return [];
    return [{ workspace, meeting, at, key, name, entity: [...identities][0], task, quote }];
  });
}

type Run = {
  overflow?: unknown;
  actionVersions?: unknown;
  workspace: string;
  meeting: string;
  runId?: string;
  at: string;
  assigned?: boolean;
};
// Read only the selected success. Recheck published identity and action text
// on the asset and exclude resolved people, cancellation and summary repairs.
export async function readOrganizationActions(db: SuggestDb, ws: string, runs: Run[]) {
  const ids = runs.filter((r) => r.workspace === ws && r.assigned && r.runId).map((r) => r.meeting);
  if (!ws || !ids.length) return [];
  const { rows } = await db.query(
    `SELECT a.id AS meeting,a.workspace_id::text AS workspace,a.content AS text,
 a.metadata#>'{analysis,summary,actionItems}' AS items,
 (a.metadata#>'{analysis,summary,actionItems}' @>
 jsonb_build_array(jsonb_build_object('who',c.raw_name,'what',c.text))) AS published,
 a.metadata#>>'{analysis,_generated,runId}' AS "runId",
 to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "when",
 'mn.commitment:'||c.id::text AS key,c.raw_name AS owner,c.text AS task,c.anchor_turns AS turns,
 c.evidence_refs->0->>'quote' AS quote,
 to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created,
 to_char(c.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS changed
 FROM mn_commitments c JOIN assets a ON a.id=c.meeting_id::text AND a.workspace_id=$1
 WHERE c.workspace_id=$1 AND a.id=ANY($2::text[]) AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
 AND a.metadata->>'archived' IS DISTINCT FROM 'true' AND a.confidentiality IN ('internal','public')
 AND c.node_status='active' AND c.retracted_at IS NULL AND c.source='staged' AND c.person_id IS NULL
 AND c.confidentiality IN ('internal','public') AND c.state IN ('on_track','at_risk','slipped','done')
 AND length(c.raw_name) BETWEEN 2 AND 80 AND strpos(c.evidence_refs->0->>'quote',c.raw_name)>0
 AND c.evidence_refs->0->>'quote' IS NOT NULL
 AND NOT c.evidence_refs @> '[{"source":"summary_conflict"}]'::jsonb
 AND NOT c.evidence_refs @> '[{"source":"summary"}]'::jsonb
 AND a.metadata#>>'{analysis,_generated,by}'='staged'
 AND jsonb_typeof(a.metadata#>'{analysis,summary,actionItems}')='array'`,
    [ws, ids],
  );
  const actions: ActionSource[] = rows.flatMap((x) => {
    const matches = runs.filter(
      (r) => r.workspace === ws && r.meeting === x.meeting && r.assigned && r.runId === x.runId,
    );
    if (matches.length !== 1) return [];
    const [run] = matches;
    if (!x.published && !matchesOverflow(run, { ...x, statement: x.task, rawName: x.owner }, x.items))
      return [];
    return [{ ...x, at: run.at, actionVersions: run.actionVersions }];
  });
  const selected = [...new Set(actions.map((a) => a.meeting))];
  if (!selected.length) return [];
  const { readStageRelations, readStageEndpoints } = await import('../../content-library/index.js');
  return organizationActions(
    ws,
    actions,
    await readStageRelations(db, ws, selected),
    await readStageEndpoints(db, ws, selected),
  );
}
