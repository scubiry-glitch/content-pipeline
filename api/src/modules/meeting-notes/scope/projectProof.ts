import { matchesAction } from '../runs/staged/actionVersion.js';
import { fragments, residualIndex } from './projectResidual.js';
import type { LanguageInput } from './projectLanguage.js';
import { witnessStatements } from './projectWitnesses.js';
import { meetingNames, type MeetingClue } from './subjectGrowth.js';
import { agendaProject } from './projectAgenda.js';
import { classificationIdentity } from './classificationIdentity.js';
import type { SuggestDb } from './suggestRepository.js';
import { readSeriesActivity } from './organizationSeries.js';
import { readCaptured, type DeliveryIndex } from './deliveryScopes.js';
import type { DeliveryPolicy, GrowthTag } from './deliveryGrowth.js';
import { eligibleSubject, meetingFamilies } from './scopeDiscovery.js';

type Scope = {
  id: string;
  name: string;
  kind: 'project' | 'client';
  status: string;
  parentId?: string | null;
  deliveryOrigin?: boolean;
  createdAt?: string;
};
const norm = (t: string) => t.normalize('NFKC').trim().toLowerCase();
export const veto = /不涉及|不属于|不参与|不归属|无关|排除|仅提及|举例|例如|比如|备选|仅供参考|借用|终止合作/;

// Load only visible, current Stage actions. Locked/occupied meetings can
// still serve as independent history, never as targets at reconciliation.
export async function readProjectEvidence(
  db: SuggestDb,
  workspace: string,
  meetings: MeetingClue[],
  scopes: Scope[],
  history: readonly { meetingId: string; scopeId: string; boundAt?: string }[],
  policy: DeliveryPolicy,
  skip: ReadonlySet<string> = new Set(),
): Promise<LanguageInput | undefined> {
  if (!workspace || policy.workspace !== workspace) return;
  const visible = new Map(meetings.filter((m) => m.ingestedAt).map((m) => [m.id, m]));
  const refs = history.filter((r) => visible.has(r.meetingId)).map((r) => ({ ...r, kind: 'project' }));
  if (new Set(refs.map((r) => r.scopeId)).size < 2 || new Set(refs.map((r) => r.meetingId)).size < 4) return;
  const runs = await readCaptured(
    db,
    workspace,
    [...visible.keys()].filter((id) => !skip.has(id)),
  );
  const first = new Map(runs.filter((r) => r.workspace === workspace && r.first).map((r) => [r.meeting, r]));
  if (!first.size) return;
  const finished = new Map([...first].map(([id, r]) => [id, r.at]));
  const latest = new Map(runs.filter((r) => r.workspace === workspace && r.last).map((r) => [r.meeting, r]));
  const actions = await readSeriesActivity(db, workspace, [...finished.keys()]);
  const nodes = new Map<string, LanguageInput['docs'][number]['nodes']>();
  const anchors: LanguageInput['anchors'] = [];
  for (const a of actions) {
    const when = visible.get(a.meeting)?.ingestedAt;
    if (
      a.workspace !== workspace ||
      !finished.has(a.meeting) ||
      !when ||
      !a.created ||
      !a.changed ||
      a.created < when ||
      a.changed < a.created ||
      !a.statement
    )
      continue;
    // A later status refresh may change updated_at without changing the work.
    // A present but mismatched digest cannot fall back to timestamp checks.
    const verified = (run: (typeof runs)[number] | undefined, live: boolean) => {
      if (!run?.at || a.created > run.at) return;
      // Without a digest only the initial pass needs a historical update cutoff.
      // Backfill reads live active actions, rechecking their quote and turn below.
      if (run.actionVersions == null) return live || a.changed <= run.at ? a.changed : undefined;
      return matchesAction(run, a) ? run.at : undefined;
    };
    const verifiedAt = {
      first: verified(first.get(a.meeting), false),
      back: verified(latest.get(a.meeting), true),
    };
    if (!verifiedAt.first && !verifiedAt.back) continue;
    const list = nodes.get(a.meeting) ?? [];
    list.push({
      key: a.key,
      kind: a.key.split(':')[0],
      originalAction: true,
      text: a.statement,
      sourceText: a.statement,
      quote: a.quote,
    });
    nodes.set(a.meeting, list);
    anchors.push({ workspace, meeting: a.meeting, key: a.key, turns: a.turns, at: a.changed, verifiedAt });
  }
  if (![...nodes.values()].some((ns) => new Set(ns.map((n) => n.kind)).size >= 2)) return;
  const { rows } = await db.query(
    `SELECT id,content FROM assets WHERE workspace_id=$1 AND id=ANY($2::text[])
 AND is_hidden IS NOT TRUE AND is_deleted IS NOT TRUE AND metadata->>'archived' IS DISTINCT FROM 'true'
 AND confidentiality IN ('public','internal')`,
    [workspace, [...visible.keys()]],
  );
  // Keep the replay identity of identical previews as well as full transcript copies.
  const families = meetingFamilies([...visible.values()], policy.families);
  const docs = rows.flatMap(({ id, content }) => {
    const m = visible.get(id);
    return m?.ingestedAt && typeof content === 'string'
      ? [
          {
            id,
            workspace,
            when: m.ingestedAt,
            day: m.date?.slice(0, 10) ?? '',
            family: families.get(id) ?? id,
            text: content,
            nodes: nodes.get(id) ?? [],
          },
        ]
      : [];
  });
  return {
    workspace,
    docs,
    refs,
    catalog: scopes.map((s) => ({ ...s, workspace })),
    deny: policy.deny,
    anchors,
    finished,
    subjects: [],
    runs: [],
  };
}

// A project can be implicit in the transcript. At least one part of its
// directory name must occur in the actual decision or commitment, however.
export function independentProjects(
  x: LanguageInput,
  first: boolean,
  skip: ReadonlySet<string> = new Set(),
  // Offline sensitivity checks only. Production has neither target feedback nor future links.
  held = false,
  related?: ReadonlyMap<string, ReadonlySet<string>>,
) {
  const goals = new Map<string, string>();
  const docs = x.docs.filter((d) => d.workspace === x.workspace);
  const targets = new Set(
    docs
      .filter(
        (d) =>
          !skip.has(d.id) &&
          d.nodes.some((n) => n.kind === 'mn.decision') &&
          d.nodes.some((n) => n.kind === 'mn.commitment'),
      )
      .map((d) => d.id),
  );
  if (!targets.size || new Set(x.refs.filter((r) => r.kind === 'project').map((r) => r.scopeId)).size < 2)
    return goals;
  const predict = residualIndex(x);
  const proposals = predict(first, held, related, { targets, omitClosest: false });
  for (const r of proposals) {
    if (!r.separate || r.nearest !== r.separate) continue;
    const d = docs.find((t) => t.id === r.meeting)!;
    const catalog = x.catalog.filter(
      (t) =>
        t.workspace === x.workspace &&
        t.kind === 'project' &&
        (!first || (t.createdAt && t.createdAt < d.when)),
    );
    const p = catalog.find((s) => s.id === r.separate);
    if (!p || !eligibleSubject(p.name, norm(p.name))) continue;
    const work = witnessStatements(d, x, first ? x.finished.get(d.id) : undefined);
    if (!work) continue;
    const utterances = norm(work.decision + '\n' + work.commitment);
    const clauses = utterances.split(/[。!?;\n]/);
    if (catalog.some((s) => s.id !== p.id && norm(s.name).length >= 2 && utterances.includes(norm(s.name))))
      continue;
    const terms = fragments(p.name);
    if (
      !terms.some((k) => eligibleSubject(k, utterances)) ||
      clauses.some((t) => veto.test(t) && terms.some((k) => t.includes(k)))
    )
      continue;
    goals.set(d.id, p.id);
  }
  if (goals.size) {
    const repeat = predict(first, held, related, { targets: new Set(goals.keys()), omitClosest: true });
    const verified = new Map(repeat.map((r) => [r.meeting, r.separate]));
    for (const [id, project] of goals) if (verified.get(id) !== project) goals.delete(id);
  }
  return goals;
}

// Never displace an existing tag, create a new scope, or use feedback on the
// target as a positive vote. Manual bindings are protected by ScopeService.
export function completeProjects(
  tags: GrowthTag[],
  meetings: MeetingClue[],
  scopes: Scope[],
  agendas: Map<string, string[]>,
  deliveries: DeliveryIndex | undefined,
  policy: DeliveryPolicy,
  choices: ReadonlyMap<string, string>,
) {
  if (!choices.size) return tags;
  const resolve = classificationIdentity(scopes, policy);
  const occupied = new Set(tags.flatMap((t) => t.meetings));
  const projects = scopes.filter((s) => s.kind === 'project');
  const names = projects.map((p) => p.name);
  const extra: GrowthTag[] = [];
  for (const d of meetings) {
    const id = choices.get(d.id);
    if (!id || occupied.has(d.id)) continue;
    const p = projects.find((s) => s.id === id);
    if (
      !p ||
      p.deliveryOrigin ||
      p.status !== 'active' ||
      scopes.some((s) => s.parentId === p.id) ||
      resolve('project', p.name, d.id)?.id !== id
    )
      continue;
    const agenda = agendaProject(d, agendas.get(d.id) ?? [], names);
    if (agenda === 'ambiguous' || (agenda && norm(agenda.name) !== norm(p.name))) continue;
    const found = [
      ...meetingNames(d, names).projects,
      ...d.names.filter((n) => n.kind === 'project').map((n) => n.name),
      ...(deliveries?.get(d.id)?.projects ?? []),
    ];
    if (
      found.some((n) => norm(n) !== norm(p.name)) ||
      veto.test(d.title) ||
      projects.some((s) => s.id !== id && norm(s.name).length >= 2 && norm(d.title).includes(norm(s.name)))
    )
      continue;
    if (
      norm(d.text)
        .split(/[。!?;\n]/)
        .some((t) => t.includes(norm(p.name)) && veto.test(t))
    )
      continue;
    extra.push({ kind: 'project', id, name: p.name, meetings: [d.id] });
  }
  return [...tags, ...extra];
}
