import { mandateCases, type MandateInput } from '../../src/modules/meeting-notes/scope/mandateProof.js';
import { freezeStack } from './meeting-stack.js';

export function mandateStudy(input: MandateInput & { refs: Parameters<typeof freezeStack>[0]['refs'] }) {
  const docs = input.docs.filter((d) => d.workspace === input.workspace);
  const first = mandateCases(input, true),
    back = mandateCases(input, false);
  const { score } = freezeStack({ ...input, roots: new Set() }, [], false);
  type Picks = Parameters<typeof score>[0];
  function report(cases: typeof first, initial: boolean) {
    // Check whether the real sample even contains a pair for a within-party swap.
    // A repeated client name is only an eligibility check, never an identity decision.
    const parties = input.catalog.filter(
      (s) =>
        s.workspace === input.workspace &&
        s.kind === 'client' &&
        s.status === 'active' &&
        s.name.trim().length >= 2,
    );
    const related = cases.flatMap((c) => {
      const at = input.runs.get(c.meeting);
      const request = c.request(true);
      return c.mentions(true).flatMap((p) => {
        const quote = p.source === c.key ? request.action : c.sources.get(p.source);
        return parties
          .filter(
            (s) =>
              (!initial || !!(at && s.createdAt && s.createdAt < at)) &&
              !input.deny.has(c.meeting + ':' + s.id) &&
              quote?.includes(s.name),
          )
          .map((s) => ({ meeting: c.meeting, key: c.key, scope: p.scope, party: s.id }));
      });
    });
    const samePartyAlternatives = new Set(
      related
        .filter((a) =>
          related.some(
            (b) => b.meeting === a.meeting && b.key !== a.key && b.party === a.party && b.scope !== a.scope,
          ),
        )
        .map((a) => a.meeting),
    ).size;
    function trial(restore: boolean) {
      const options = new Map<string, Set<string>>();
      for (const c of cases)
        for (const t of c.mentions(restore)) {
          if (!options.has(c.meeting)) options.set(c.meeting, new Set());
          options.get(c.meeting)!.add(t.scope);
        }
      const picks: Picks = new Map();
      for (const [id, choices] of options)
        if (choices.size === 1) picks.set(id, [{ kind: 'project', id: [...choices][0], novel: false }]);
      return picks;
    }
    const direct = trial(false),
      restored = trial(true);
    const added = new Map([...restored].filter(([id]) => !direct.has(id)));
    const lost = new Map([...direct].filter(([id]) => !restored.has(id)));
    const count = (rows: typeof cases) => new Set(rows.map((r) => r.meeting)).size;
    const proofs = cases.filter((c) => c.request(true).evidence.length);
    return {
      samePartyAlternatives,
      grounded: count(cases),
      withProof: count(proofs),
      items: proofs.length,
      distinct: count(proofs.filter((c) => !c.mentions(false).length && c.mentions(true).length)),
      direct: score(direct),
      restored: score(restored),
      added: score(added),
      lost: score(lost),
    };
  }
  return { total: docs.length, first: report(first, true), back: report(back, false) };
}
