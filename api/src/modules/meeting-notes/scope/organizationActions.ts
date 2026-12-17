import { matchesAction } from '../runs/staged/actionVersion.js';
import type { StageRelation, StageEndpoint } from '../../content-library/index.js';
import { sourceLocator } from './actionSources.js';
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
  const locators = new Map<string, ReturnType<typeof sourceLocator>>();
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
    if (!locators.has(a.text)) {
      const raw = sourceLocator(a.text);
      const visible = sourceLocator(a.text.replace(/<!--[\s\S]*?(?:-->|$)/g, ' '));
      locators.set(a.text, (value, turns) => {
        const hit = visible(value, turns);
        if (hit && raw(value, turns)?.turn === hit.turn) return hit;
      });
    }
    const locate = locators.get(a.text)!;
    const hit = locate(quote, a.turns);
    if (!hit || !eligibleSubject(name, hit.context, hit.context) || !eligibleSubject(name, norm(task), task))
      return [];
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
      if (e.entityType !== 'company' && e.entityType !== 'organization') return [];
      identities.add(e.entity);
      if (e.side === 'subject' && locate(f.quote, f.turns)) subject = true;
    }
    if (!subject || identities.size !== 1) return [];
    return [{ workspace, meeting, at, key, name, entity: [...identities][0], task, quote }];
  });
}

type Run = { actionVersions?: unknown; workspace: string; meeting: string; runId?: string; at: string; assigned?: boolean };
// Read only the selected success. Recheck published identity and action text
// on the asset and exclude resolved people, cancellation and summary repairs.
export async function readOrganizationActions(db: SuggestDb, ws: string, runs: Run[]) {
  const ids = runs.filter((r) => r.workspace === ws && r.assigned && r.runId).map((r) => r.meeting);
  if (!ws || !ids.length) return [];
  const { rows } = await db.query(
    `SELECT a.id AS meeting,a.workspace_id::text AS workspace,a.content AS text,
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
 AND length(c.raw_name) BETWEEN 2 AND 80 AND strpos(c.text,c.raw_name)>0
 AND c.evidence_refs->0->>'quote' IS NOT NULL
 AND NOT c.evidence_refs @> '[{"source":"summary_conflict"}]'::jsonb
 AND NOT c.evidence_refs @> '[{"source":"summary"}]'::jsonb
 AND a.metadata#>>'{analysis,_generated,by}'='staged'
 AND a.metadata#>'{analysis,summary,actionItems}' @>
 jsonb_build_array(jsonb_build_object('who',c.raw_name,'what',c.text))`,
    [ws, ids],
  );
  const actions: ActionSource[] = rows.flatMap((x) => {
    const matches = runs.filter(
      (r) => r.workspace === ws && r.meeting === x.meeting && r.assigned && r.runId === x.runId,
    );
    return matches.length === 1 ? [{ ...x, at: matches[0].at, actionVersions: matches[0].actionVersions }] : [];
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
