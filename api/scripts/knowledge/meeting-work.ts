import { projectOrigins } from './meeting-origins.js';
import { hierarchyReport } from './meeting-hierarchy.js';
import { commissionReport } from './meeting-commissions.js';
import { lineReport, type Worklines } from './meeting-worklines.js';
import { definitionReport, type Results } from './meeting-definitions.js';
import { projectCardReport } from './meeting-project-cards.js';
import type { applyProjectCards } from '../../src/modules/meeting-notes/scope/projectCards.js';
import { indexSubjectCases, reviewSubjectCases } from '../../src/modules/meeting-notes/scope/subjectCases.js';
import type { businessBriefs } from '../../src/modules/meeting-notes/scope/businessBriefs.js';
import { briefReport } from './meeting-briefs.js';
import { goalContinuity } from '../../src/modules/meeting-notes/scope/goalContinuity.js';
import { goalReport } from './meeting-goals.js';
import type { spokenParties } from '../../src/modules/meeting-notes/scope/spokenParties.js';
import { speechReport } from './meeting-speech.js';
import { sourceMandates } from '../../src/modules/meeting-notes/scope/sourceMandates.js';
import { anchoredParties } from '../../src/modules/meeting-notes/scope/anchoredParties.js';
import type { SubjectClaim } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import {
  retrieveProjects,
  type indexExecution,
} from '../../src/modules/meeting-notes/scope/projectRetrieval.js';
import {
  projectContinuation,
  type ProjectEdge,
} from '../../src/modules/meeting-notes/scope/projectContinuation.js';
import type { BusinessMeeting, BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import { planWork, type workEvidence } from '../../src/modules/meeting-notes/scope/workProfiles.js';
import type { businessReport } from './meeting-report.js';
import type { replayTasks } from './meeting-continuity.js';
import type { Growth } from './meeting-discovery.js';

type Choice = { meeting: string; scope: string };
export function mergeWork(base: Choice[], added: Choice[], scopes: BusinessScope[]) {
  const projects = new Set(scopes.filter((s) => s.kind === 'project').map((s) => s.id));
  const merged = [...base];
  for (const { meeting, scope } of added) {
    if (
      merged.some(
        (t) => t.meeting === meeting && (t.scope === scope || (projects.has(t.scope) && projects.has(scope))),
      )
    )
      continue;
    merged.push({ meeting, scope });
  }
  return merged;
}

export function addedEvidence<T extends Choice>(rows: T[], added: Choice[]) {
  return rows.filter((t) => added.some((a) => a.meeting === t.meeting && a.scope === t.scope));
}

export function workSample(ids: string[], rows: ReturnType<typeof workEvidence>, known: ReadonlySet<string>) {
  const measure = (sample: string[]) => {
    const visible = new Set(sample);
    const eligible = rows.filter((m) => visible.has(m.id));
    return {
      records: visible.size,
      eligible: eligible.length,
      typed: eligible.filter((t) => t.identities.length).length,
      objects: eligible.filter((t) => t.work.length).length,
    };
  };
  const gapIds = ids.filter((id) => !known.has(id));
  return { all: measure(ids), gap: measure(gapIds), gapIds };
}

type Reference = { meetingId: string; scopeId: string; kind: string };
export function relationAudit(
  docs: BusinessMeeting[],
  edges: ProjectEdge[],
  refs: Reference[],
  deny: ReadonlySet<string>,
  workspaceId: string,
) {
  const visible = new Map(docs.map((m) => [m.id, m.family || m.id]));
  const seen = new Set<string>(),
    meetings = new Set<string>();
  const stats = { edges: 0, meetings: 0, agree: 0, different: 0, noReference: 0 };
  const projects = (id: string) =>
    refs
      .filter((t) => t.meetingId === id && t.kind === 'project' && !deny.has(id + ':' + t.scopeId))
      .map((t) => t.scopeId);
  for (const e of edges) {
    if (
      !workspaceId ||
      e.workspaceId !== workspaceId ||
      !e.id ||
      seen.has(e.id) ||
      !visible.has(e.meeting) ||
      !visible.has(e.prior) ||
      visible.get(e.meeting) === visible.get(e.prior)
    )
      continue;
    seen.add(e.id);
    meetings.add(e.meeting);
    stats.edges++;
    const a = projects(e.meeting),
      b = projects(e.prior);
    if (a.length !== 1 || b.length !== 1) stats.noReference++;
    else if (a[0] === b[0]) stats.agree++;
    else stats.different++;
  }
  stats.meetings = meetings.size;
  return stats;
}
// After prediction only. The reference is needed to ask whether that specific
// project's name was present, never to nominate or rank a candidate.
function unnamedReferences(
  docs: BusinessMeeting[],
  catalog: BusinessScope[],
  refs: Reference[],
  deny: ReadonlySet<string>,
) {
  const visible = new Map(docs.map((m) => [m.id, m]));
  const usable = refs.filter((r) => r.kind === 'project' && !deny.has(r.meetingId + ':' + r.scopeId));
  const project = (id: string) => {
    const rows = usable.filter((r) => r.meetingId === id);
    return rows.length === 1
      ? catalog.find((s) => s.kind === 'project' && s.id === rows[0].scopeId)
      : undefined;
  };
  const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
  const mentions = (m: BusinessMeeting, s: BusinessScope) =>
    [s.name, ...(s.aliases ?? [])].map(norm).some((n) => n.length >= 2 && norm(m.text).includes(n));
  const missing = docs.flatMap((m) => {
    const s = project(m.id);
    return s && !mentions(m, s) ? [{ m, s }] : [];
  });
  return { visible, project, mentions, missing };
}
export function retrievalReach(
  docs: BusinessMeeting[],
  catalog: BusinessScope[],
  near: ReadonlyMap<string, string[]>,
  refs: Reference[],
  deny: ReadonlySet<string>,
) {
  const { visible, project, mentions, missing } = unnamedReferences(docs, catalog, refs, deny);
  const stats = {
    unnamed: missing.length,
    retrieved: 0,
    nearestSame: 0,
    nearestOther: 0,
    nearestUnknown: 0,
    same: 0,
    named: 0,
    both: 0,
  };
  for (const { m, s } of missing) {
    const sources = (near.get(m.id) ?? []).flatMap((id) => {
      const p = visible.get(id);
      if (!p || (p.family || p.id) === (m.family || m.id)) return [];
      const actual = project(id);
      return [{ known: !!actual, same: actual === s, named: mentions(p, s) }];
    });
    if (!sources.length) continue;
    stats.retrieved++;
    if (!sources[0].known) stats.nearestUnknown++;
    else if (sources[0].same) stats.nearestSame++;
    else stats.nearestOther++;
    if (sources.some((t) => t.same)) stats.same++;
    if (sources.some((t) => t.named)) stats.named++;
    if (sources.some((t) => t.same && t.named)) stats.both++;
  }
  return stats;
}
export function relationReach(
  ws: string,
  docs: BusinessMeeting[],
  catalog: BusinessScope[],
  edges: ProjectEdge[],
  refs: Reference[],
  deny: ReadonlySet<string>,
) {
  const { visible, project, mentions, missing } = unnamedReferences(docs, catalog, refs, deny);
  function measure(first: boolean) {
    const stats = { linked: 0, same: 0, named: 0, both: 0 };
    for (const { m, s } of missing) {
      const sources = edges.flatMap((e) => {
        if (!ws || e.workspaceId !== ws || !e.id || e.meeting !== m.id) return [];
        const p = visible.get(e.prior);
        if (
          !p ||
          (p.family ?? p.id) === (m.family ?? m.id) ||
          (first && (!p.when || !m.when || p.when >= m.when))
        )
          return [];
        return [{ same: project(p.id) === s, named: mentions(p, s) }];
      });
      if (sources.length) stats.linked++;
      if (sources.some((x) => x.same)) stats.same++;
      if (sources.some((x) => x.named)) stats.named++;
      if (sources.some((x) => x.same && x.named)) stats.both++;
    }
    return stats;
  }
  return { unnamed: missing.length, first: measure(true), back: measure(false) };
}
export function evaluateWork(
  ws: string,
  ids: string[],
  input: {
    claims: SubjectClaim[];
    rows: ReturnType<typeof workEvidence>;
    reserved: string[];
    protectedNames: string[];
  },
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  tasks: Awaited<ReturnType<typeof replayTasks>>,
  report: ReturnType<typeof businessReport>,
  refs: Reference[],
  growth: { arrival: Growth; backfill: Growth },
  docs: BusinessMeeting[],
  edges: ProjectEdge[],
  index: Awaited<ReturnType<typeof indexExecution>>,
  speech?: Awaited<ReturnType<typeof spokenParties>>,
  briefs?: Awaited<ReturnType<typeof businessBriefs>>,
  verdicts?: import('../../src/modules/meeting-notes/scope/attribution.js').Verdict[],
  cards?: {
    first: ReturnType<typeof applyProjectCards>;
    back: ReturnType<typeof applyProjectCards>;
    clients?: import('../../src/modules/meeting-notes/scope/clientHierarchy.js').Clients;
    roles?: import('../../src/modules/meeting-notes/scope/commissionRoles.js').RoleResult;
    learned?: { first: Results; back: Results; lines?: { first: Worklines; back: Worklines } };
  },
) {
  const { rows, reserved, protectedNames } = input;
  const cases = indexSubjectCases(ws, index.docs, catalog, deny, protectedNames);
  const known = new Set(refs.filter((t) => !deny.has(t.meetingId + ':' + t.scopeId)).map((t) => t.meetingId));
  const audit = (first: boolean) => {
    const pass = first ? tasks.arrival : tasks.cold;
    const { links, groups } = planWork(ws, rows, catalog, deny, reserved, protectedNames, pass.ranks, first);
    const merged = mergeWork(pass.choices, links, catalog);
    const fresh = merged.slice(pass.choices.length);
    const continuations = projectContinuation(ws, docs, edges, catalog, deny, pass.ranks, first);
    const extended = mergeWork(merged, continuations, catalog);
    const additions = extended.slice(merged.length);
    const added = addedEvidence(continuations, additions);
    const retrieval = retrieveProjects(index, catalog, deny, pass.ranks, first);
    const combined = mergeWork(extended, retrieval.choices, catalog);
    const retrieved = combined.slice(extended.length);
    const prev = first ? growth.arrival : growth.backfill;
    const extra = [
      ...prev,
      ...groups.filter((g) => !prev.some((t) => t.meeting === g.meeting && t.id === g.id)),
    ];
    const parties = anchoredParties(ws, docs, catalog, deny, input.claims, reserved, protectedNames, first);
    const partyLinks = mergeWork(combined, parties.links, catalog);
    const newLinks = partyLinks.slice(combined.length);
    const linkEvidence = addedEvidence(parties.links, newLinks);
    const newGroups = parties.groups.filter(
      (g) => !extra.some((t) => t.id === g.id && t.meeting === g.meeting),
    );
    const withParties = (sample: string[]) =>
      report(sample, first, partyLinks, pass.ranks, [...extra, ...newGroups]);
    const proposals = sourceMandates(ws, index.docs, catalog, deny, protectedNames, pass.ranks, first);
    const priorProjects = new Set(extra.filter((g) => g.kind === 'project').map((g) => g.meeting));
    const projects = new Set(catalog.filter((s) => s.kind === 'project').map((s) => s.id));
    const mandates = mergeWork(
      partyLinks,
      proposals.filter((l) => !projects.has(l.scope) || !priorProjects.has(l.meeting)),
      catalog,
    );
    const withMandates = (sample: string[]) =>
      report(sample, first, mandates, pass.ranks, [...extra, ...newGroups]);
    const chains = goalContinuity(ws, index.docs, catalog, deny, protectedNames, pass.ranks, first);
    const goals = goalReport(
      docs,
      catalog,
      deny,
      mandates,
      [...extra, ...newGroups],
      pass.ranks,
      first,
      report,
      chains,
      refs,
      protectedNames,
      speech?.links ?? [],
      [...reviewSubjectCases(cases, first).values()].flatMap((t) => t.client.accepted ?? []),
      verdicts,
    );
    const brief = briefs
      ? briefReport(
          ws,
          ids,
          briefs,
          catalog,
          deny,
          protectedNames,
          reserved,
          input.claims,
          pass.ranks,
          first,
          mandates,
          [...extra, ...newGroups],
          report,
          known,
        )
      : undefined;
    const spoken = speech
      ? speechReport(
          docs,
          catalog,
          deny,
          mandates,
          [...extra, ...newGroups],
          pass.ranks,
          first,
          report,
          speech.links,
          known,
        )
      : undefined;
    const legacy = docs.filter((m) => !m.nodes.some((n) => n.originalAction)).map((m) => m.id);
    const noAction = docs
      .filter((m) => !m.nodes.some((n) => n.kind === 'mn.decision' || n.kind === 'mn.commitment'))
      .map((m) => m.id);
    const delta = (sample: string[]) => {
      const before = withParties(sample),
        after = withMandates(sample);
      return {
        total: sample.length,
        before: before.covered,
        after: after.covered,
        projectHit: after.project.hit - before.project.hit,
        projectConflict: after.project.conflict - before.project.conflict,
        projectUnverified: after.project.unverified - before.project.unverified,
        clientHit: after.clientMatch - before.clientMatch,
        clientOther: after.clientOther - before.clientOther,
        clientUnknown: after.clientUnknown - before.clientUnknown,
      };
    };
    const missing = docs.filter((m) => withParties([m.id]).covered === 0);
    const missingEvidence = (subset: BusinessMeeting[]) => ({
      remaining: subset.length,
      noRaw: subset.filter((m) => !m.text.trim()).length,
      noAction: subset.filter((m) => !m.nodes.some((t) => ['mn.decision', 'mn.commitment'].includes(t.kind)))
        .length,
      original: subset.filter((m) => m.nodes.some((t) => t.originalAction)).length,
      verifiedActor: subset.filter((m) => m.nodes.some((t) => t.kind === 'mn.commitment' && t.actor)).length,
      quote: subset.filter((m) => m.nodes.some((t) => t.quote)).length,
    });
    const compare = (kind: string, rows: Choice[] = fresh) => {
      const stats = { matched: 0, different: 0, unverified: 0 };
      for (const t of rows) {
        if (!catalog.some((s) => s.kind === kind && s.id === t.scope)) continue;
        const actual = refs.filter((r) => r.meetingId === t.meeting && r.kind === kind);
        if (!actual.length) stats.unverified++;
        else if (actual.some((r) => r.scopeId === t.scope)) stats.matched++;
        else stats.different++;
      }
      return stats;
    };
    return {
      stats: {
        ...(brief ? { brief: brief.stats } : {}),
        goals: goals.stats,
        ...(spoken ? { speech: spoken.stats } : {}),
        mandates: {
          candidates: proposals.length,
          viaQuestions: proposals.filter((l) => l.prior).length,
          all: delta(ids),
          legacy: delta(legacy),
          noAction: delta(noAction),
          noReference: delta(ids.filter((id) => !known.has(id))),
        },
        parties: {
          eligible: parties.links.length,
          added: newLinks.length,
          corroborated: linkEvidence.filter((t) => t.evidence.length > 1).length,
          focused: linkEvidence.filter((t) => t.clauses).length,
          missing: missingEvidence(missing),
          noReferences: missingEvidence(missing.filter((m) => !known.has(m.id))),
          groups: newGroups.length,
          ...compare('client', newLinks),
        },
        retrieval: {
          reach: retrievalReach(docs, catalog, retrieval.near, refs, deny),
          eligible: retrieval.choices.length,
          added: retrieved.length,
          unnamed: addedEvidence(retrieval.choices, retrieved).filter((t) => t.unnamed).length,
          ...compare('project', retrieved),
        },
        continuation: {
          eligible: continuations.length,
          added: added.length,
          unnamed: added.filter((t) => t.unnamed).length,
          byRelation: added.filter((t) => t.reason === 'relation').length,
          ...compare('project', added),
        },
        links: links.length,
        typed: links.filter((l) => l.facts.length).length,
        groups: groups.length,
        project: compare('project'),
        client: compare('client'),
      },
      brief,
      goals,
      spoken,
      mandates: withMandates,
      anchored: withParties,
      retrieved: (ids: string[]) => report(ids, first, combined, pass.ranks, extra),
      continued: (ids: string[]) => report(ids, first, extended, pass.ranks, extra),
      score: (ids: string[], withDiscovery = false) =>
        report(ids, first, merged, pass.ranks, withDiscovery ? extra : groups),
    };
  };
  const arrival = audit(true),
    back = audit(false);
  function progressScore(first: boolean, ids: string[], extra: Choice[] = []) {
    const learned = cards?.learned;
    if (!cards || !learned?.lines) throw Error('missing project worklines');
    const phase = first ? 'first' : 'back';
    return (first ? arrival : back).goals.withCards(
      ids,
      cards[phase],
      learned[phase],
      learned.lines[phase],
      [],
      extra,
    );
  }
  function origins(ids: string[], first: boolean) {
    const learned = cards?.learned;
    if (!cards || !learned?.lines) return;
    const phase = first ? 'first' : 'back';
    const goals = first ? arrival.goals : back.goals;
    const lines = learned.lines[phase];
    return projectOrigins(ids, docs, catalog, cards[phase], refs, deny, (id) =>
      goals.withCards([id], cards[phase], learned[phase], lines),
    );
  }
  function hierarchy(ids: string[], first: boolean) {
    const learned = cards?.learned;
    if (!cards?.clients || !learned?.lines || !cards.roles) return;
    const phase = first ? 'first' : 'back';
    const lines = learned.lines[phase];
    const goals = first ? arrival.goals : back.goals;
    return hierarchyReport(cards.clients, cards.roles.links, refs, deny, ids, catalogScore);
    function catalogScore(sample: string[], extra: { meeting: string; scope: string }[]) {
      return goals.withCards(sample, cards![phase], learned![phase], lines, extra);
    }
  }
  const { all, gap, gapIds } = workSample(ids, rows, known);
  return {
    progressScore,
    stats: {
      ...all,
      ...(speech ? { speech: speech.stats } : {}),
      relations: relationAudit(docs, edges, refs, deny, ws),
      reach: relationReach(ws, docs, catalog, edges, refs, deny),
      first: arrival.stats,
      back: back.stats,
      unreferenced: {
        ...gap,
        first: arrival.score(gapIds).covered,
        anchoredFirst: arrival.anchored(gapIds).covered,
        anchoredBack: back.anchored(gapIds).covered,
        retrievedFirst: arrival.retrieved(gapIds).covered,
        retrievedBack: back.retrieved(gapIds).covered,
        continuedFirst: arrival.continued(gapIds).covered,
        continuedBack: back.continued(gapIds).covered,
        back: back.score(gapIds).covered,
      },
    },
    reports: (ids: string[]) => ({
      ...(arrival.brief && back.brief
        ? { briefFirst: arrival.brief.score(ids), briefBack: back.brief.score(ids) }
        : {}),
      ...(verdicts
        ? { attributionFirst: arrival.goals.attribution(ids), attributionBack: back.goals.attribution(ids) }
        : {}),
      ...(cards
        ? {
            ...(cards.learned
              ? {
                  ...(cards.learned.lines
                    ? {
                        ...(cards.roles
                          ? {
                              ...(cards.clients
                                ? {
                                    hierarchyFirst: hierarchy(ids, true),
                                    hierarchyBack: hierarchy(ids, false),
                                  }
                                : {}),
                              roleInputs: cards.roles.stats,
                              commissionFirst: commissionReport(
                                cards.roles,
                                cards.learned.lines.first,
                                refs,
                                deny,
                                ids,
                                catalog,
                                (sample, extra) =>
                                  arrival.goals.withCards(
                                    sample,
                                    cards.first,
                                    cards.learned!.first,
                                    cards.learned!.lines!.first,
                                    extra,
                                  ),
                              ),
                              commissionBack: commissionReport(
                                cards.roles,
                                cards.learned.lines.back,
                                refs,
                                deny,
                                ids,
                                catalog,
                                (sample, extra) =>
                                  back.goals.withCards(
                                    sample,
                                    cards.back,
                                    cards.learned!.back,
                                    cards.learned!.lines!.back,
                                    extra,
                                  ),
                              ),
                            }
                          : {}),
                        originFirst: origins(ids, true),
                        originBack: origins(ids, false),
                        worklineFirst: arrival.goals.withCards(
                          ids,
                          cards.first,
                          cards.learned.first,
                          cards.learned.lines.first,
                        ),
                        worklineBack: back.goals.withCards(
                          ids,
                          cards.back,
                          cards.learned.back,
                          cards.learned.lines.back,
                        ),
                        linesFirst: lineReport(cards.learned.lines.first, refs, deny, ids),
                        linesBack: lineReport(cards.learned.lines.back, refs, deny, ids),
                      }
                    : {}),
                  learnedFirst: arrival.goals.withCards(ids, cards.first, cards.learned.first),
                  learnedBack: back.goals.withCards(ids, cards.back, cards.learned.back),
                  definitionsFirst: definitionReport(cards.learned.first, refs, deny, ids),
                  definitionsBack: definitionReport(cards.learned.back, refs, deny, ids),
                }
              : {}),
            projectFirst: arrival.goals.withCards(ids, cards.first),
            projectBack: back.goals.withCards(ids, cards.back),
            cardsFirst: projectCardReport(cards.first, refs, deny, ids, arrival.goals.reviewed),
            cardsBack: projectCardReport(cards.back, refs, deny, ids, back.goals.reviewed),
          }
        : {}),
      reviewedFirst: arrival.goals.reviewed(ids),
      reviewedBack: back.goals.reviewed(ids),
      goalFirst: arrival.goals.score(ids),
      goalBack: back.goals.score(ids),
      wideGoalFirst: arrival.goals.score(ids, true),
      wideGoalBack: back.goals.score(ids, true),
      ...(speech
        ? { goalSpeechFirst: arrival.goals.combined(ids), goalSpeechBack: back.goals.combined(ids) }
        : {}),
      ...(arrival.spoken && back.spoken
        ? {
            speechFirst: arrival.spoken.score(ids, false),
            speechBack: back.spoken.score(ids, false),
            strictSpeechFirst: arrival.spoken.score(ids, true),
            strictSpeechBack: back.spoken.score(ids, true),
          }
        : {}),
      mandatesFirst: arrival.mandates(ids),
      mandatesBack: back.mandates(ids),
      anchoredFirst: arrival.anchored(ids),
      anchoredBack: back.anchored(ids),
      retrievedFirst: arrival.retrieved(ids),
      retrievedBack: back.retrieved(ids),
      continuedFirst: arrival.continued(ids),
      continuedBack: back.continued(ids),
      workFirst: arrival.score(ids),
      workBack: back.score(ids),
      combinedFirst: arrival.score(ids, true),
      combinedBack: back.score(ids, true),
    }),
  };
}
