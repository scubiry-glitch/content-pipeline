import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';
import { workRetrieval } from './meeting-work-cases.js';
import type { WorkInput } from '../../src/modules/meeting-notes/scope/stageWork.js';
type Input = WorkInput &
  Pick<Parameters<typeof freezeStack>[0], 'refs'> & {
    base: { first: Proposal[]; back: Proposal[] };
    // Backfill sources are classified in isolation to avoid learning from the target.
    isolated: Proposal[];
  };
type Picks = ReturnType<typeof freezeStack>['kept'];

// A stress test: ask about every meeting still without a project. No generative
// model, no actual start assumed, no reference-derived root or transitive join.
export async function reviewStudy(input: Input, encode: Parameters<typeof workRetrieval>[1]) {
  const retrieval = await workRetrieval(input, encode);
  const options = { ...input, roots: new Set<string>() };
  const classify = (rows: Proposal[], first: boolean) =>
    freezeStack(options, [{ name: 'automatic', rows }], first);
  const run = (first: boolean) => {
    const seed = classify(first ? input.base.first : input.base.back, first);
    const { kept, score, refs } = seed;
    const roots = first ? kept : classify(input.isolated, false).kept;
    const packets = retrieval.packets(first);
    const rank = retrieval.byFact(first);
    const single: Picks = new Map(),
      multiple: Picks = new Map(),
      actor: Picks = new Map();
    const projects = (m: string) =>
      refs.filter((x) => x.meetingId === m && x.kind === 'project').map((x) => x.scopeId);
    const byId = new Map(packets.map((row) => [row.target.id, row]));
    const unassigned = {
      total: 0,
      withPrior: 0,
      withoutPrior: 0,
      unknown: 0,
      withoutFacts: 0,
      openFive: 0,
      extraFive: 0,
      byItem: 0,
      itemFive: 0,
      sameBudget: 0,
      offered: 0,
      automaticRoot: 0,
      directoryReady: 0,
      anyRoot: 0,
      attainable: 0,
      correctRoot: 0,
      reviewedItems: 0,
      returnedItems: 0,
    };
    const noPrior = new Set<string>();
    for (const { joint: p } of packets) {
      const id = p.id;
      if (kept.get(id)?.some((t) => t.kind === 'project')) continue;
      unassigned.total++;
      const shown = new Set(p.eligible.slice(0, 5));
      const shownFamilies = new Set([...shown].map((m) => byId.get(m)!.joint.family));
      const pool = new Set<string>();
      const perItem: string[][] = [];
      const votes = new Map<string, Set<string>>(),
        actors = new Set<string>();
      const support = new Map<string, string>();
      for (const { meeting, fact } of p.sources.values()) {
        if (meeting !== id) continue;
        unassigned.reviewedItems++;
        const matches = rank(id, fact.key)
          .filter((m) => !shownFamilies.has(byId.get(m.meeting)!.joint.family))
          .slice(0, 5);
        perItem.push(matches.map((m) => m.meeting));
        unassigned.returnedItems += matches.length;
        for (const match of matches) {
          const family = byId.get(match.meeting)!.joint.family;
          pool.add(family);
          const root = roots.get(match.meeting)?.find((c) => c.kind === 'project' && !c.novel);
          if (!root || !p.allowed(root.id)) continue;
          // A transcript passage alone cannot carry a Stage item's identity.
          const prior = byId.get(match.meeting)!.joint;
          const source = [...prior.sources.values()].find(
            (s) => s.meeting === match.meeting && s.fact.key === match.key,
          );
          if (!source) continue;
          support.set(match.meeting, root.id);
          if (!votes.has(root.id)) votes.set(root.id, new Set());
          votes.get(root.id)!.add(prior.family);
          if (fact.actor && fact.actor === source.fact.actor) actors.add(root.id);
        }
      }
      if (!p.request.current.facts.length) unassigned.withoutFacts++;
      if (pool.size) unassigned.offered++;
      if (support.size) unassigned.automaticRoot++;
      if (votes.size === 1) {
        const [scope, families] = [...votes][0];
        const proposal = [{ id: scope, kind: 'project' as const, novel: false }];
        single.set(id, proposal);
        if (families.size >= 2) multiple.set(id, proposal);
        if (actors.has(scope)) actor.set(id, proposal);
      }
      // References consulted only after choices and provenance for this query are fixed.
      const truth = projects(id);
      if (!truth.length) {
        unassigned.unknown++;
        continue;
      }
      const shared = (m: string) => projects(m).some((x) => truth.includes(x));
      if (truth.some(p.allowed)) unassigned.directoryReady++;
      if (
        p.eligible.some((source) =>
          roots
            .get(source)
            ?.some((t) => t.kind === 'project' && !t.novel && p.allowed(t.id) && truth.includes(t.id)),
        )
      )
        unassigned.anyRoot++;
      if (
        p.eligible.some(
          (source) =>
            !shownFamilies.has(byId.get(source)!.joint.family) &&
            roots
              .get(source)
              ?.some((t) => t.kind === 'project' && !t.novel && p.allowed(t.id) && truth.includes(t.id)),
        )
      )
        unassigned.attainable++;
      if (p.eligible.some(shared)) unassigned.withPrior++;
      else {
        unassigned.withoutPrior++;
        noPrior.add(id);
      }
      if ([...shown].some(shared)) unassigned.openFive++;
      else {
        if (p.eligible.slice(5, 10).some(shared)) unassigned.extraFive++;
        // Alternate items at each rank, counting just one rendition per source.
        const round = new Map<string, string>();
        for (let i = 0; i < 5; i++)
          for (const candidates of perItem) {
            const source = candidates[i];
            if (!source) continue;
            const family = byId.get(source)!.joint.family;
            if (!round.has(family)) round.set(family, source);
          }
        if ([...round.values()].slice(0, 5).some(shared)) unassigned.itemFive++;
        if ([...round.values()].some(shared)) unassigned.byItem++;
        if (p.eligible.slice(5, 5 + round.size).some(shared)) unassigned.sameBudget++;
      }
      if ([...support.values()].some((s) => truth.includes(s))) unassigned.correctRoot++;
    }
    function audit(added: Picks) {
      const total = new Map(kept);
      for (const [id, picks] of added) total.set(id, [...(kept.get(id) ?? []), ...picks]);
      return {
        added: score(added),
        total: score(total),
        noPrior: [...added.keys()].filter((id) => noPrior.has(id)).length,
      };
    }
    return {
      baseline: score(kept),
      unassigned,
      single: audit(single),
      multiple: audit(multiple),
      actor: audit(actor),
    };
  };
  return { ...retrieval.stats, first: run(true), back: run(false) };
}
