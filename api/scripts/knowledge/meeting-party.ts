import { partyLedger, type PartyInput } from '../../src/modules/meeting-notes/scope/partyLedger.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

// Opportunity bound only: accept even counterexamples. No inferred roles or links are published.
export function partyStudy(
  input: PartyInput & {
    refs: Parameters<typeof freezeStack>[0]['refs'];
    base: { first: Proposal[]; back: Proposal[] };
  },
) {
  const p = partyLedger(input);
  const anyRole = new Map(
    [...p.requests].map(([id, list]) => [id, list.map(({ at }) => ({ at, role: 'provider' }))]),
  );
  const exact = p.resolve(anyRole);
  const synchronous = p.resolve(anyRole, true);
  function score(mode: 'first' | 'back') {
    const { kept, score } = freezeStack(
      { ...input, roots: new Set() },
      [{ name: 'arrival', rows: input.base[mode] }],
      mode === 'first',
    );
    function ceiling(rows: typeof exact.first) {
      const plus = new Map(kept);
      const added = new Map<string, typeof rows>();
      for (const row of rows) {
        if (kept.has(row.meeting)) continue;
        const group = added.get(row.meeting) ?? [];
        if (!group.some((r) => r.id === row.id)) group.push(row);
        added.set(row.meeting, group);
        plus.set(row.meeting, group);
      }
      return { possible: new Set(rows.map((r) => r.meeting)).size, added: score(added), combined: plus.size };
    }
    return {
      base: score(kept),
      anyMention: new Set([...kept.keys(), ...organizations]).size,
      observed: ceiling(exact[mode]),
      ...(mode === 'first' ? { synchronous: ceiling(synchronous.first) } : {}),
    };
  }
  const typed = (kind: 'client' | 'project') =>
    new Set(
      input.subjects
        .filter(
          (f) =>
            f.workspaceId === input.workspace &&
            p.requests.has(f.meetingId) &&
            (f.entityType === 'project') === (kind === 'project'),
        )
        .map((f) => f.meetingId),
    );
  const organizations = typed('client');
  return {
    total: p.requests.size,
    project: typed('project').size,
    organization: organizations.size,
    atArrival: [...p.atArrival.values()].filter((list) => list.length).length,
    grounded: [...p.requests.values()].filter((list) => list.length).length,
    first: score('first'),
    back: score('back'),
  };
}
