import { sourceLocator } from '../../src/modules/meeting-notes/scope/actionSources.js';
import { verifiedEvolution } from '../../src/modules/meeting-notes/scope/evolutionGraph.js';
import { replayLogic, type LogicInput } from '../../src/modules/meeting-notes/scope/logicReplay.js';
import {
  responsibilityAt,
  type ResponsibilityChange,
} from '../../src/modules/meeting-notes/scope/responsibilityTimeline.js';
import type { LanguageInput } from '../../src/modules/meeting-notes/scope/projectLanguage.js';
import type { DeliveryIndex } from '../../src/modules/meeting-notes/scope/deliveryScopes.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

type Base = Record<'first' | 'back', Proposal[]>;
type Sources = {
  roster?: { workspace: string; meeting: string; key: string; actor: string; organization?: string }[];
  firstDelivery?: DeliveryIndex;
  backDelivery?: DeliveryIndex;
};
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();

// Only facts attached to the particular work item can supply positive evidence.
// Keep the historical source and target labels out of the state machine.
export function responsibilityStudy(x: LanguageInput, graph: LogicInput, base: Base, sources: Sources) {
  const { workspace } = x;
  if (!workspace || workspace !== graph.workspace) throw Error('workspace mismatch');
  const { byId, nodes, ordered, family } = verifiedEvolution({ ...graph, runs: x.finished });
  const changes = { first: [] as ResponsibilityChange[], back: [] as ResponsibilityChange[] };
  replayLogic(graph, undefined, (first, c) => {
    if (c.rel !== 'handover_from') return;
    const current = nodes.get(c.from)!,
      prior = nodes.get(c.to)!;
    const recorded = [
      c.at,
      current.at,
      prior.at,
      byId.get(current.meeting)!.when,
      byId.get(prior.meeting)!.when,
    ];
    changes[first ? 'first' : 'back'].push({
      workspace,
      from: c.to,
      to: c.from,
      meeting: c.meeting,
      kind: c.rel,
      ...c.transfer,
      recorded: recorded.every(Boolean) ? recorded.sort().at(-1)! : '',
    });
  });
  const reports = ordered.filter((e) => ['completes', 'progresses', 'cancels'].includes(e.rel));
  const closures = reports.flatMap((e): ResponsibilityChange[] => {
    if (e.rel !== 'completes' && e.rel !== 'cancels') return [];
    const d = byId.get(e.meeting)!;
    return [
      {
        workspace,
        meeting: e.meeting,
        from: e.to,
        kind: e.rel,
        recorded: d.when && e.at ? [d.when, e.at].sort()[1] : '',
        effective: d.day,
      },
    ];
  });
  const grade = { ...x, roots: new Set<string>() };
  function pass(mode: 'first' | 'back', index?: DeliveryIndex) {
    const first = mode === 'first',
      history = [...changes[mode], ...closures];
    const start = { name: 'baseline', rows: base[mode] };
    const baseline = freezeStack(grade, [start], first);
    const marks = {
      anchored: new Set<string>(),
      person: new Set<string>(),
      roster: new Set<string>(),
      affiliation: new Set<string>(),
      subject: new Set<string>(),
      readable: new Set<string>(),
      resolved: new Set<string>(),
      owner: new Set<string>(),
      transferred: new Set<string>(),
      item: new Set<string>(),
      identified: new Set<string>(),
    };
    const votes: Proposal[] = [];
    for (const e of reports) {
      if (e.rel === 'cancels') continue;
      const d = byId.get(e.meeting)!,
        origin = nodes.get(e.to)!,
        source = byId.get(origin.meeting)!;
      const cutoff = first ? x.finished.get(d.id) : undefined;
      if (
        !e.at ||
        !origin.at ||
        !source.when ||
        !d.when ||
        e.at < d.when ||
        origin.at < source.when ||
        (first && (!cutoff || source.when >= d.when || e.at > cutoff || origin.at > cutoff))
      )
        continue;
      const tick = (field: keyof typeof marks) => marks[field].add(d.id);
      tick('readable');
      const target = responsibilityAt({ workspace, meeting: d.id, key: e.to, day: d.day, cutoff }, history);
      if (target) {
        tick('resolved');
        // What could be recovered from older runs without a delivery snapshot?
        // A person's identity or a mentioned subject is not scope evidence.
        const node = x.docs
          .find((r) => r.workspace === workspace && r.id === source.id)
          ?.nodes.find((n) => n.key === e.to);
        if (node?.originalAction && node.sourceText && node.quote) {
          const locate = sourceLocator(source.text);
          const anchor = x.anchors.find(
            (a) =>
              a.workspace === workspace &&
              a.meeting === source.id &&
              a.key === e.to &&
              a.at &&
              a.at >= source.when &&
              (!first || a.at < d.when) &&
              locate(node.quote!, a.turns),
          );
          if (anchor) {
            tick('anchored');
            if (node.actor) {
              tick('person');
              const known =
                !first &&
                sources.roster?.find(
                  (r) =>
                    r.workspace === workspace &&
                    r.meeting === source.id &&
                    r.key === e.to &&
                    r.actor === node.actor,
                );
              if (known) {
                tick('roster');
                if (known.organization) tick('affiliation');
              }
            }
            const run = x.runs.find(
              (r) =>
                r.workspace === workspace &&
                r.meeting === source.id &&
                (first ? r.first : r.last) &&
                (!first || r.at < d.when),
            );
            if (
              run?.runId &&
              x.subjects.some(
                (f) =>
                  f.workspaceId === workspace &&
                  f.meetingId === source.id &&
                  f.runId === run.runId &&
                  f.createdAt >= source.when &&
                  f.createdAt <= run.at &&
                  f.entity &&
                  ['project', 'company', 'organization'].includes(f.entityType) &&
                  f.subject &&
                  f.quote &&
                  f.quote.includes(f.subject) &&
                  node.quote!.includes(f.subject) &&
                  locate(f.quote, f.turns),
              )
            )
              tick('subject');
          }
        }
      }
      const grounded = (key: string) => {
        const node = nodes.get(key);
        if (!node) return [];
        const doc = byId.get(node.meeting)!;
        if (
          family.get(doc.id) === family.get(d.id) ||
          !doc.when ||
          !node.at ||
          (first && (!cutoff || doc.when >= d.when || node.at > cutoff))
        )
          return [];
        return (index?.get(doc.id)?.proofs ?? []).filter(
          (p) =>
            p.workspace === workspace &&
            p.meeting === doc.id &&
            p.key === key &&
            !p.explicitOnly &&
            p.at >= doc.when &&
            (!first || p.at < d.when) &&
            p.deliverable &&
            p.quote.includes(p.deliverable) &&
            p.action.includes(p.deliverable) &&
            e.quote.includes(p.deliverable),
        );
      };
      const items = new Set(grounded(e.to).map((p) => p.deliverable));
      if (items.size !== 1) continue;
      const [item] = items;
      tick('item');
      const state = responsibilityAt(
        { workspace, meeting: d.id, key: e.to, day: d.day, cutoff, item },
        history,
      );
      if (!state) continue;
      tick('resolved');
      if (state.via.length) tick('transferred');
      const responsible = nodes.get(state.key)!;
      const direct = grounded(state.key).filter((p) => p.deliverable === item);
      const roles = new Map<string, Set<string>>();
      function add(role: string, name?: string) {
        if (!name) return;
        roles.set(role, (roles.get(role) ?? new Set<string>()).add(norm(name)));
      }
      for (const proof of direct) {
        add('provider', proof.provider);
        add('recipient', proof.recipient);
        add('commissioner', proof.context?.commissioner.value);
        add('project', proof.project);
      }
      if (!roles.size || [...roles.values()].some((s) => s.size !== 1)) continue;
      tick('owner');
      for (const [role, names] of roles) {
        const [name] = names;
        const matches = x.catalog.filter(
          (s) =>
            s.workspace === workspace &&
            norm(s.name) === name &&
            (!first || (s.createdAt && s.createdAt < d.when)),
        );
        if (matches.length !== 1) continue;
        const [s] = matches;
        if (
          s.status !== 'active' ||
          s.kind !== (role === 'project' ? 'project' : 'client') ||
          [d.id, source.id, responsible.meeting, ...state.via].some((id) => x.deny.has(id + ':' + s.id))
        )
          continue;
        tick('identified');
        votes.push({ meeting: d.id, scope: s.id });
      }
    }
    const result = freezeStack(grade, [start, { name: 'responsibility', rows: votes }], first);
    const counts = (keys: Set<string>) => ({
      all: keys.size,
      gaps: [...keys].filter((id) => !baseline.kept.has(id)).length,
    });
    return {
      anchored: counts(marks.anchored),
      person: counts(marks.person),
      roster: counts(marks.roster),
      affiliation: counts(marks.affiliation),
      subject: counts(marks.subject),
      handover: changes[mode].length,
      dated: changes[mode].filter((c) => c.effective).length,
      readable: counts(marks.readable),
      resolved: counts(marks.resolved),
      transferred: marks.transferred.size,
      items: counts(marks.item),
      roles: counts(marks.owner),
      identified: counts(marks.identified),
      competing: result.frozen[1].competing,
      gain: result.score(result.frozen[1].gain),
    };
  }
  return { first: pass('first', sources.firstDelivery), back: pass('back', sources.backDelivery) };
}
