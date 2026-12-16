import type { Client } from 'pg';
import type { BusinessMeeting, BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import { businessPlan } from '../../src/modules/meeting-notes/scope/businessScope.js';
import { rosterForBusiness } from '../../src/modules/meeting-notes/scope/rosterForBusiness.js';
import { planWork } from '../../src/modules/meeting-notes/scope/workProfiles.js';
import {
  projectContinuation,
  type ProjectEdge,
} from '../../src/modules/meeting-notes/scope/projectContinuation.js';
import { anchoredParties } from '../../src/modules/meeting-notes/scope/anchoredParties.js';
import { sourceMandates } from '../../src/modules/meeting-notes/scope/sourceMandates.js';
import { goalContinuity } from '../../src/modules/meeting-notes/scope/goalContinuity.js';
import { buildProjectCards } from '../../src/modules/meeting-notes/scope/projectCards.js';
import { indexDefinitions } from '../../src/modules/meeting-notes/scope/projectDefinitions.js';
import { projectContrast } from '../../src/modules/meeting-notes/scope/projectContrast.js';
import { readAttendees, relationReport } from './meeting-relations.js';
import {
  readMeetingSubjectFacts,
  readTypedMeetingSubjects,
} from '../../src/modules/content-library/index.js';
import { readEdgeTimes } from './meeting-sequence.js';
import { readCorrections } from './meeting-corrections.js';
import { buildCaseIndex } from './meeting-fusion.js';
import { selectorReport } from './meeting-selector.js';
import { nominate } from './meeting-three-pass.js';
import { replayDiscovery } from './meeting-discovery.js';
import { readRelationNetwork } from './meeting-work-archive.js';
import { stackReport, type Layer, type Proposal } from './meeting-stack.js';

type Input = {
  workspace: string;
  docs: BusinessMeeting[];
  catalog: (BusinessScope & { createdAt?: string })[];
  deny: ReadonlySet<string>;
  refs: Parameters<typeof stackReport>[0]['refs'];
  edges: ProjectEdge[];
  days: ReadonlyMap<string, string>;
  base: { first: Proposal[]; back: Proposal[] };
};
export async function compareStack(db: Client, input: Input, encode: Parameters<typeof nominate>[5]) {
  const { workspace: ws, docs: source, catalog, deny, edges, base } = input;
  if (!ws) throw Error('workspace required');
  const ids = source.map((d) => d.id);
  const people = await readAttendees(db, ws, ids);
  const organizations = await readTypedMeetingSubjects(db, ws, ids);
  const typed = await readMeetingSubjectFacts(db, ws, ids);
  const roster = await rosterForBusiness(db, ws, source);
  const docs = roster.docs.map((d) => ({
    ...d,
    workspace: ws,
    subjectFacts: typed.filter((t) => t.meetingId === d.id),
  }));
  const network = await readRelationNetwork(db, ws, ids);
  const roots = new Set(
    docs
      .filter(
        (d) =>
          !network.some(
            (e) =>
              e.meeting === d.id &&
              docs.some(
                (p) =>
                  p.id === e.prior && p.when && p.when < d.when && (p.family ?? p.id) !== (d.family ?? d.id),
              ),
          ),
      )
      .map((d) => d.id),
  );
  const growth = await replayDiscovery(db, ws, docs, catalog, undefined, undefined, deny);
  const { reserved, protectedNames, claims, rows } = growth.work;
  const business = businessPlan(docs, catalog, [], deny);
  // No historical membership labels in any predictor. The three streams see
  // the same full directory. First-pass eligibility is applied to frozen winners.
  const votes = await nominate(ws, docs, catalog, deny, protectedNames, encode);
  const terms = async (xs: string[]) => xs.map(() => []);
  const cards = await buildProjectCards(ws, docs, catalog, deny, protectedNames, terms);
  const index = await indexDefinitions(ws, cards, docs, catalog, terms, true);
  const contrast = projectContrast(ws, index, catalog, deny);
  const scoring = {
    workspace: ws,
    docs,
    catalog: catalog.map((s) => ({ ...s, workspace: ws })),
    refs: input.refs,
    deny,
    roots,
  };
  const corrections = await readCorrections(db, ws, ids);
  const replayCases = buildCaseIndex(
    scoring,
    people,
    organizations,
    votes.windows,
    corrections,
    votes.blind,
    { days: input.days, edges, edgeTimes: await readEdgeTimes(db, ws, edges) },
  );
  function run(first: boolean) {
    const ranks = new Map(
      votes.decisions.flatMap((t) => (t.project.raw.length ? [[t.d.id, t.project.raw[0]] as const] : [])),
    );
    const parties = anchoredParties(ws, docs, catalog, deny, claims, reserved, protectedNames, first);
    const work = planWork(ws, rows, catalog, deny, reserved, protectedNames, ranks, first);
    const continuation = projectContinuation(ws, docs, edges, catalog, deny, ranks, first);
    const core: Layer[] = [
      { name: 'base', rows: first ? base.first : base.back },
      { name: 'execution', rows: business.filter((t) => t.reason === 'execution' || t.reason === 'subject') },
      {
        name: 'continuity',
        rows: [
          ...business.filter((t) => t.reason === 'continuation' || t.reason === 'history'),
          ...continuation,
          ...goalContinuity(ws, docs, catalog, deny, protectedNames, ranks, first),
        ],
      },
      { name: 'discovery', rows: first ? growth.arrival : growth.backfill },
      { name: 'work', rows: [...work.links, ...work.groups] },
      { name: 'parties', rows: [...parties.links, ...parties.groups] },
      { name: 'mandates', rows: sourceMandates(ws, docs, catalog, deny, protectedNames, ranks, first) },
    ];
    const compare: Layer = {
      name: 'contrast',
      rows: ids.flatMap((meeting) => {
        const scope = contrast.predict(meeting, first).accepted;
        return scope ? [{ meeting, scope }] : [];
      }),
    };
    type Choice = 'raw' | 'execution' | 'objective' | 'majority' | 'reviewed' | 'reviewedBack';
    function suggest(name: string, policy: Choice | 'named', kind?: BusinessScope['kind']): Layer {
      const proposals: Proposal[] = [];
      for (const { d, project, client } of votes.decisions) {
        for (const k of ['client', 'project'] as const) {
          if (kind && k !== kind) continue;
          const view = k === 'client' ? client : project;
          const scope = policy === 'named' ? view.raw[0] : view[policy][0];
          if (!scope) continue;
          if (policy === 'named') {
            const f = votes.features[k].get(d.id)?.find((t) => t.scope === scope)?.features;
            // Each stream contributes four features. Positive score lift means
            // that a disambiguated name was found, not just a vector neighbor.
            if (
              !f ||
              f[9] <= 0 ||
              !((view.execution[0] === scope && f[5] > 0) || (view.objective[0] === scope && f[1] > 0))
            )
              continue;
          }
          proposals.push({ meeting: d.id, scope });
        }
      }
      return { name, rows: proposals };
    }
    const reviewed = suggest('reviewed', first ? 'reviewed' : 'reviewedBack');
    const named = suggest('named', 'named');
    const majority = suggest('majority', 'majority');
    const speech = suggest('speech', 'raw'),
      actions = suggest('actions', 'execution'),
      goals = suggest('goals', 'objective');
    const report = (layers: Layer[]) => stackReport(scoring, layers, first);
    const strong = [...core, reviewed];
    const conservative = report(strong);
    const expanded = report([...strong, compare, named]);
    const broad = report([...strong, compare, named, majority, speech, actions, goals]);
    const clients = report([
      ...strong,
      suggest('namedClient', 'named', 'client'),
      suggest('majorityClient', 'majority', 'client'),
      suggest('speechClient', 'raw', 'client'),
    ]);
    const singles = [speech, actions, goals, majority].map((l) => report([...strong, l]).layers.at(-1)!);
    const agreement = [...strong, compare, named];
    const selector = selectorReport(
      scoring,
      [...agreement, speech, actions, goals],
      agreement.length,
      first,
      votes.features,
    );
    const relations = relationReport(scoring, people, organizations, first, agreement);
    const operatorRelations = relationReport(scoring, people, organizations, first, agreement, true);
    const fusion = replayCases(agreement, first);
    return {
      conservative,
      expanded,
      broad,
      clients,
      singles,
      selector,
      relations,
      operatorRelations,
      fusion,
    };
  }
  return { roots: roots.size, first: run(true), back: run(false) };
}
