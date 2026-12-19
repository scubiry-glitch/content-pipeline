import { summaryActionLimit } from '../../src/modules/meeting-notes/runs/staged/actionOverflow.js';
import { restoreFactSpans } from '../../src/modules/meeting-notes/runs/staged/factSpans.js';
import { languageInduction, namingComparison } from './meeting-language-induction.js';
import { compareClientReading } from './meeting-client-reading.js';
import { agendaControl } from './meeting-agenda-control.js';
import { prepareContinuity, type SubjectAnchor, spokenParties } from './meeting-spoken-parties.js';
import { prepareChoiceControl } from './meeting-choice-control.js';
import { prepareOpportunity } from './meeting-intake.js';
import { prepareRoster, speakerLabels } from './meeting-attendance-control.js';
import type { readAttendees } from './meeting-relations.js';
import type { Teams } from './meeting-team-control.js';
import { projectTargets, topicAt, type TopicSource } from './meeting-topic-control.js';
import { quantityControl } from './meeting-quantity-control.js';
import { prepareTransfer } from './meeting-transfer-control.js';
import type { StageEndpoint, StageRelation } from '../../src/modules/content-library/index.js';
import type { PartyRegistry } from '../../src/modules/meeting-notes/scope/classificationIdentity.js';
import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import {
  activityLocator,
  visibleActivityTurns,
} from '../../src/modules/meeting-notes/scope/activityTurns.js';
import { kernel } from '../../src/modules/meeting-notes/scope/projectResidual.js';
import type { freezeStack } from './meeting-stack.js';

type Input = Parameters<typeof freezeStack>[0];
type Doc = Input['docs'][number];
type Project = Input['catalog'][number];
type Run = {
  workspace: string;
  meeting: string;
  first: boolean;
  last: boolean;
  at: string;
  runId?: string;
  assigned?: boolean;
  groups?: string;
  commitments?: string;
  overflow?: unknown;
  factSpans?: unknown;
  promptVersion?: string;
  persistedFacts?: string | null;
};
export type GapEvidence = Partial<
  Pick<import('./meeting-arrival.js').EvidenceClock, 'agendas' | 'firstDelivery' | 'backDelivery'>
> & {
  intake?: Parameters<typeof prepareOpportunity>[3];
  attendees?: Awaited<ReturnType<typeof readAttendees>>;
  teams?: Teams;
  evolution?: import('./meeting-followup-scope.js').FollowupEvidence;
  topics?: ReadonlyMap<string, TopicSource>;
  registry?: PartyRegistry;
  texts: ReadonlyMap<string, { text: string }>;
  runs: Run[];
  facts: StageRelation[];
  endpoints: StageEndpoint[];
};
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const includes = (text: string, p: Project) => norm(p.name).length >= 2 && text.includes(norm(p.name));

// An absent current fact does not show that the earlier run produced no facts.
// Its persisted count can explain a gap but cannot recover a deleted claim.
function describe(doc: Doc, first: boolean, x: GapEvidence, speech: string) {
  const runs = x.runs.filter(
    (r) => r.workspace === doc.workspace && r.meeting === doc.id && (first ? r.first : r.last),
  );
  const r = runs.length === 1 ? runs[0] : undefined;
  if (!r?.runId || !doc.when || !r.at || r.at < doc.when) return;
  const facts = x.facts.filter(
    (f) =>
      f.workspaceId === doc.workspace &&
      f.meetingId === doc.id &&
      f.runId === r.runId &&
      f.createdAt >= doc.when &&
      f.createdAt <= r.at &&
      f.quote &&
      f.subject &&
      f.predicate &&
      f.object,
  );
  const locate = activityLocator(x.texts.get(doc.id)?.text ?? '');
  const entities = new Set<string>();
  const work: { turn: number; object: string; quote: string }[] = [];
  const embedded: { object: string; quote: string }[] = [];
  const anchors: SubjectAnchor[] = [];
  const targets: { name: string; entity: string; quote: string }[] = [];
  const unlinked = new Set<string>();
  let unsupported = false;
  const parties: { name: string; entity: string; quote: string }[] = [];
  const objects = new Map<string, Set<string>>();
  const claims: string[] = [],
    quotes: string[] = [];
  for (const f of facts) {
    const hit = locate(f.quote, f.turns);
    if (!hit) continue;
    claims.push(norm([f.subject, f.predicate, f.object].join('\n')));
    const quote = norm(f.quote);
    quotes.push(quote);
    const item = norm(f.object);
    work.push({ turn: hit.turn, object: item, quote });
    if (quote.includes(norm(f.subject)) && quote.includes(norm(f.predicate)))
      embedded.push({ object: item, quote });
    if (item.length >= 2 && /\p{L}/u.test(item) && quote.includes(item) && item !== norm(f.subject)) {
      const spans = objects.get(item) ?? new Set<string>();
      spans.add(quote);
      objects.set(item, spans);
      const matches = x.endpoints.filter(
        (e) =>
          e.workspaceId === doc.workspace && e.meetingId === doc.id && e.id === f.id && e.side === 'object',
      );
      const [target] = matches;
      if (
        matches.length === 1 &&
        target.entityType === 'project' &&
        target.entity &&
        target.entity === f.objectEntityId &&
        target.name === f.object &&
        target.quote === f.quote &&
        target.createdAt === f.createdAt &&
        Array.isArray(target.turns) &&
        target.turns.includes(hit.turn)
      )
        targets.push({ name: item, entity: target.entity, quote });
    }
    const subjects = x.endpoints.filter(
      (e) =>
        e.workspaceId === doc.workspace && e.meetingId === doc.id && e.id === f.id && e.side === 'subject',
    );
    const e = subjects.length === 1 ? subjects[0] : undefined;
    if (
      e?.entity &&
      (e.entityType === 'company' || e.entityType === 'organization' || e.entityType === 'project') &&
      e.name === f.subject &&
      e.quote === f.quote &&
      e.createdAt === f.createdAt &&
      Array.isArray(e.turns) &&
      e.turns.includes(hit.turn) &&
      norm(e.name).length >= 2 &&
      (f.subjectEntityId == null || f.subjectEntityId === e.entity)
    ) {
      const name = norm(e.name);
      anchors.push({
        name,
        entity: e.entity,
        quote,
        turn: hit.turn,
        object: item,
        kind: e.entityType === 'project' ? 'project' : 'client',
      });
      if (e.entityType === 'project' || !quote.includes(name)) continue;
      entities.add(e.entity);
      parties.push({ name, entity: e.entity, quote });
    } else if (subjects.length || f.subjectEntityId != null) unsupported = true;
    else unlinked.add(norm(f.subject));
  }
  const status: 'anchored' | 'unlocated' | 'missingStored' | 'unproven' = claims.length
    ? 'anchored'
    : facts.length
      ? 'unlocated'
      : Number(r.persistedFacts) > 0
        ? 'missingStored'
        : 'unproven';
  const laterFacts = status === 'missingStored' && x.facts.some(
    (f) => f.workspaceId === doc.workspace && f.meetingId === doc.id &&
      !!f.runId && f.runId !== r.runId && f.createdAt > r.at,
  );
  // A replaced object is evidence about a prior reading only. Never add it
  // to current relations, entity anchors, live assignments or first votes.
  const last = first && laterFacts && !r.last && r.factSpans
    ? x.runs.filter(t => t.workspace === doc.workspace && t.meeting === doc.id && t.last) : [];
  const replaced = last.length === 1 && last[0].runId && last[0].runId !== r.runId &&
    x.facts.some(f => f.workspaceId === doc.workspace && f.meetingId === doc.id &&
      f.runId === last[0].runId && f.createdAt > r.at && f.createdAt <= last[0].at);
  const archived = replaced && r.promptVersion
    ? restoreFactSpans(
        { workspace: doc.workspace, meeting: doc.id, runId: r.runId, promptVersion: r.promptVersion },
        x.texts.get(doc.id)?.text ?? '', Number(r.persistedFacts), r.factSpans,
      ) : [];
  return {
    id: doc.id,
    assignment: r.assigned ? {
      merged: r.groups === '2',
      beyond: Number(r.commitments) > summaryActionLimit,
      saved: r.overflow != null,
    } : undefined,
    runId: r.runId,
    when: doc.when,
    at: r.at,
    status,
    laterFacts,
    archived,
    speech,
    entities,
    subjects: parties,
    work,
    anchors,
    embedded,
    targets,
    unlinked,
    unsupported,
    objects,
    claims: claims.join('\n'),
    quotes: quotes.join('\n'),
  };
}

type Example = NonNullable<ReturnType<typeof describe>>;
type Neighbor = { source: string; name?: string };
type Row = {
  meeting: string;
  projects: Project[];
  example?: Example;
  named?: string;
  pool?: { source: Example; shared: boolean }[];
  uploads?: string[];
  intake?: Neighbor;
  speech?: Neighbor;
  stage?: Neighbor;
  shared?: Neighbor;
};

// A source is selected without knowing whether it has a project binding.
// Keep the same candidate pool across the speech and Stage comparisons.
function retrieve(
  workspace: string,
  docs: Doc[],
  catalog: Project[],
  evidence: GapEvidence,
  first: boolean,
  speech: Map<string, string>,
  original: Map<string, { n: number; text: string }[]>,
  labels: Map<string, Set<string>>,
) {
  const projects = catalog
    .filter((p) => p.workspace === workspace && p.kind === 'project' && p.status === 'active')
    .map((p) => ({ ...p }));
  const rows: Row[] = docs.map((d) => ({
    meeting: d.id,
    example: describe(d, first, evidence, speech.get(d.id) ?? ''),
    projects: projects.filter((p) => !first || (p.createdAt && p.createdAt < d.when)),
  }));
  // Count independent eligible runs before looking at feedback or classification.
  const responsibility = { assigned: 0, merged: 0, beyond: 0, saved: 0, owners: 0, separate: 0 };
  const index = first ? evidence.firstDelivery : evidence.backDelivery;
  for (const { example } of rows) {
    if (!example?.assignment) continue;
    responsibility.assigned++;
    for (const k of ['merged', 'beyond', 'saved'] as const)
      if (example.assignment[k]) responsibility[k]++;
    const owners = index?.get(example.id)?.owners?.filter(
      (a) => a.workspace === workspace && a.meeting === example.id && a.at === example.at,
    );
    if (owners?.length) responsibility.owners++;
    if (owners?.some((a) => !norm(a.task).includes(norm(a.name)))) responsibility.separate++;
  }
  const completion = first ? rows.map((r) => ({ ...r })) : [];
  const spoken = kernel(docs.map((d) => speech.get(d.id) ?? ''));
  const stage = kernel(rows.map((r) => r.example?.claims ?? ''));
  for (const [i, row] of rows.entries()) {
    const q = row.example;
    if (!q || !row.projects.length) continue;
    const named = row.projects.filter((p) => includes(q.speech, p));
    if (named.length === 1) row.named = named[0].id;
    // Separate the upload clock from the completion clock. These sources
    // do not need a successful run and may contribute only their raw speech.
    const a = spoken.row(i);
    const uploads = docs
      .flatMap((d, j) =>
        i !== j && d.when && (!first || d.when < q.when) && speech.get(d.id)
          ? [{ id: d.id, score: a[j] }]
          : [],
      )
      .sort((l, r) => r.score - l.score);
    row.uploads = uploads.map((u) => u.id);
    const best = uploads[0];
    if (best?.score > 0 && best.score !== uploads[1]?.score) {
      const names = row.projects.filter((p) => includes(speech.get(best.id)!, p));
      row.intake = { source: best.id, name: names.length === 1 ? names[0].id : undefined };
    }
    if (!q.claims) continue;
    const b = stage.row(i);
    const peers = rows.flatMap((s, j) => {
      const t = s.example;
      if (!t?.claims || i === j || (first && t.when >= q.when)) return [];
      return [{ t, speech: a[j], stage: b[j], common: [...q.entities].some((k) => t.entities.has(k)) }];
    });
    // The contrast changes only when an earlier upload's first run must
    // have finished. Never move the directory or upload cutoff.
    const rank = (out: Row, eligible: typeof peers) => {
      out.pool = eligible.map((p) => ({ source: p.t, shared: p.common }));
      const ranked = eligible.map((p) => ({ ...p, shared: p.common ? p.stage : 0 }));
      for (const k of ['speech', 'stage', 'shared'] as const) {
        const [top, runner] = ranked.sort((l, r) => r[k] - l[k]);
        if (!top || top[k] <= 0 || top[k] === runner?.[k]) continue;
        // An explicit, unique directory name in the source is a diagnostic
        // candidate only. No binding, title, current alias or feedback is used.
        const names = row.projects.filter((p) => includes(top.t.speech, p));
        out[k] = { source: top.t.id, name: names.length === 1 ? names[0].id : undefined };
      }
    };
    rank(row, first ? peers.filter((p) => p.t.at < q.when) : peers);
    if (first)
      rank(
        completion[i],
        peers.filter((p) => p.t.at < q.at),
      );
  }
  const topics = rows.map((r) =>
    topicAt(
      evidence.topics?.get(r.meeting),
      r.example,
      evidence.texts.get(r.meeting)?.text ?? '',
      original.get(r.meeting) ?? [],
      first,
    ),
  );
  return {
    rows,
    completion,
    responsibility,
    induction: languageInduction(workspace, rows, catalog, first, original, evidence.teams),
    reading: compareClientReading(workspace, docs, catalog, first, evidence, speech),
    agenda: agendaControl(workspace, rows, first, evidence),
    targets: projectTargets(workspace, rows, topics, first, evidence),
    transfer: prepareTransfer(
      docs,
      rows,
      spoken,
      first,
      topics,
      evidence.teams,
      prepareRoster(docs, rows, first, spoken, speech, labels, evidence.attendees, evidence.teams),
    ),
    quantities: quantityControl(docs, rows, speech, spoken, first),
  };
}

// Retrospective only. Even when the right prior meetings are given, the
// project and a repeated object may appear in completely different facts.
function traceSource(d: Example, target: Project, sources: Example[]) {
  const project = norm(target.name);
  const items = [...d.objects].filter(([k]) => !project.includes(k) && !k.includes(project));
  const flags = { spoken: false, quoted: false, literal: false, object: false, both: false, joint: false };
  for (const s of sources) {
    const spoken = includes(s.speech, target);
    flags.spoken ||= spoken;
    flags.quoted ||= includes(s.quotes, target);
    for (const [item, current] of items) {
      flags.literal ||= s.speech.includes(item);
      for (const quote of s.objects.get(item) ?? []) {
        if (current.has(quote)) continue;
        flags.object = true;
        flags.both ||= spoken;
        flags.joint ||= includes(quote, target);
      }
    }
  }
  return flags;
}

const comparison = () => ({ retrieved: 0, same: 0, different: 0, unnamedSame: 0, unnamedDifferent: 0 });
const gradeName = () => ({ hit: 0, conflict: 0, unknown: 0, veto: 0 });

function score(rows: Row[], covered: ReadonlyMap<string, unknown>, refs: Input['refs'], deny: Input['deny']) {
  const result = {
    blank: 0,
    noRun: 0,
    noDirectory: 0,
    eligible: 0,
    evidence: { unproven: 0, missingStored: 0, laterFacts: 0, unlocated: 0, anchored: 0, entity: 0 },
    reference: { none: 0, ambiguous: 0, late: 0, available: 0 },
    names: { quoted: 0, statedOnly: 0, spokenOnly: 0, absent: 0 },
    trace: { spoken: 0, quoted: 0, literal: 0, object: 0, both: 0, joint: 0 },
    pool: { anchored: 0, sameProject: 0, unnamed: 0, shared: 0 },
    intake: { ...comparison(), sameProject: 0, alsoAnchored: 0 },
    intakeName: gradeName(),
    speech: comparison(),
    stage: comparison(),
    shared: comparison(),
    directName: gradeName(),
    sourceName: gradeName(),
    agreement: gradeName(),
  };
  const labels = new Map<string, Set<string>>();
  for (const r of refs) {
    if (r.kind !== 'project') continue;
    const set = labels.get(r.meetingId) ?? new Set<string>();
    set.add(r.scopeId);
    labels.set(r.meetingId, set);
  }
  const projectRefs = (id: string) => labels.get(id) ?? new Set<string>();
  for (const row of rows) {
    if (covered.has(row.meeting)) continue;
    result.blank++;
    const d = row.example;
    if (!d) {
      result.noRun++;
      continue;
    }
    if (!row.projects.length) {
      result.noDirectory++;
      continue;
    }
    result.eligible++;
    result.evidence[d.status]++;
    if (d.laterFacts) result.evidence.laterFacts++;
    if (d.entities.size) result.evidence.entity++;
    const actual = projectRefs(row.meeting);
    const target = actual.size === 1 ? row.projects.find((p) => actual.has(p.id)) : undefined;
    result.reference[!actual.size ? 'none' : actual.size > 1 ? 'ambiguous' : target ? 'available' : 'late']++;
    if (
      target &&
      row.uploads?.some((id) => {
        const prior = projectRefs(id);
        return prior.size === 1 && prior.has(target.id);
      })
    ) {
      result.intake.sameProject++;
      if (d.claims) result.intake.alsoAnchored++;
    }
    if (target && d.claims) {
      result.pool.anchored++;
      const possible = row.pool?.filter((p) => {
        const origin = projectRefs(p.source.id);
        return origin.size === 1 && origin.has(target.id);
      });
      if (possible?.length) {
        result.pool.sameProject++;
        const flags = traceSource(
          d,
          target,
          possible.map((p) => p.source),
        );
        for (const key of Object.keys(flags) as (keyof typeof flags)[]) if (flags[key]) result.trace[key]++;
        if (!includes(d.speech, target)) result.pool.unnamed++;
        if (possible.some((p) => p.shared)) result.pool.shared++;
      }
    }
    if (target)
      result.names[
        includes(d.quotes, target)
          ? 'quoted'
          : includes(d.claims, target)
            ? 'statedOnly'
            : includes(d.speech, target)
              ? 'spokenOnly'
              : 'absent'
      ]++;
    for (const k of ['intake', 'speech', 'stage', 'shared'] as const) {
      const n = row[k];
      if (!n) continue;
      const metric = result[k];
      metric.retrieved++;
      const origin = projectRefs(n.source);
      if (!target || origin.size !== 1) continue;
      const same = origin.has(target.id);
      metric[same ? 'same' : 'different']++;
      if (!includes(d.speech, target)) metric[same ? 'unnamedSame' : 'unnamedDifferent']++;
    }
    const grade = (metric: ReturnType<typeof gradeName>, id?: string, source?: string) => {
      if (!id) return;
      if (deny.has(row.meeting + ':' + id) || (source && deny.has(source + ':' + id))) metric.veto++;
      else metric[!actual.size ? 'unknown' : actual.has(id) ? 'hit' : 'conflict']++;
    };
    grade(result.directName, row.named);
    grade(result.intakeName, row.intake?.name, row.intake?.source);
    grade(result.sourceName, row.shared?.name, row.shared?.source);
    if (row.shared?.source === row.speech?.source)
      grade(result.agreement, row.shared?.name, row.shared?.source);
  }
  return result;
}

export function prepareGaps(
  workspace: string,
  docs: ReadonlyMap<string, Doc>,
  ids: ReadonlySet<string>,
  catalog: Project[],
  evidence: GapEvidence,
  undated: number,
) {
  const targets = [...docs.values()].filter((d) => d.workspace === workspace && ids.has(d.id));
  const labels = new Map<string, Set<string>>();
  const original = new Map(
    targets.map((d) => {
      const content = evidence.texts.get(d.id)?.text ?? '';
      const source = buildStage0({ content });
      const turns = visibleActivityTurns(content, source.turns);
      labels.set(d.id, speakerLabels(source, turns));
      return [d.id, turns];
    }),
  );
  const speech = new Map([...original].map(([id, turns]) => [id, norm(turns.map((t) => t.text).join('\n'))]));
  const first = retrieve(workspace, targets, catalog, evidence, true, speech, original, labels);
  const back = retrieve(workspace, targets, catalog, evidence, false, speech, original, labels);
  const compare = namingComparison(first.induction, back.induction);
  const opportunities = evidence.intake && {
    first: prepareOpportunity(
      workspace,
      targets,
      catalog,
      evidence.intake,
      speech,
      first.rows,
      true,
      undated,
    ),
    back: prepareOpportunity(workspace, targets, catalog, evidence.intake, speech, back.rows, false, undated),
  };
  const registry = evidence.registry;
  const early = registry && spokenParties(workspace, first.rows, original, catalog, registry, true);
  const late = registry && spokenParties(workspace, back.rows, original, catalog, registry, false);
  const atArrival = prepareContinuity(
    workspace,
    first.rows,
    original,
    catalog,
    registry,
    true,
    evidence.teams,
  );
  const atReview = prepareContinuity(
    workspace,
    back.rows,
    original,
    catalog,
    registry,
    false,
    evidence.teams,
  );
  const mask = registry?.workspace === workspace ? registry.reservations.map((r) => r.name) : [];
  const earlyChoice = prepareChoiceControl(workspace, first.rows, catalog, true, evidence.teams);
  const lateChoice = prepareChoiceControl(workspace, back.rows, catalog, false, evidence.teams, mask);
  return (
    initial: boolean,
    covered: ReadonlyMap<string, unknown>,
    refs: Input['refs'],
    deny: Input['deny'],
    sources: Parameters<typeof earlyChoice>[3] = [],
    frozen = covered,
  ) => {
    const responsibility = (initial ? first : back).responsibility;
    const induction = (initial ? first : back).induction.score(frozen, refs, deny);
    const { laterNaming, reanalysis } = compare(frozen, refs, deny);
    const reading = (initial ? first : back).reading(frozen, refs, deny);
    const agenda = (initial ? first : back).agenda(frozen, refs, deny);
    const targets = (initial ? first : back).targets(frozen, refs, deny);
    const continuity = (initial ? atArrival : atReview)(frozen, refs, deny);
    const choice = (initial ? earlyChoice : lateChoice)(frozen, refs, deny, sources);
    const result = score(initial ? first.rows : back.rows, covered, refs, deny);
    let completion;
    if (initial) {
      const { pool, trace, speech, stage, shared, sourceName, agreement } = score(
        first.completion,
        covered,
        refs,
        deny,
      );
      completion = { pool, trace, speech, stage, shared, sourceName, agreement };
    }
    const voices = (initial ? early : late)?.(covered, refs, deny);
    const transfer = (initial ? first : back).transfer(covered, refs, deny);
    const quantities = (initial ? first : back).quantities(covered, refs, deny);
    const opportunity = (initial ? opportunities?.first : opportunities?.back)?.(covered, refs);
    return { ...result, completion, voices, transfer, quantities, opportunity, choice, continuity, targets, agenda, reading, induction, laterNaming, reanalysis, responsibility };
  };
}
