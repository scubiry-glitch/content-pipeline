import type { StageEndpoint } from '../../../src/modules/content-library/index.js';
import type { BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import type { BusinessNode } from '../../../src/modules/meeting-notes/scope/projectFacts.js';
import { sourceLocator, type readActionAnchors } from '../../../src/modules/meeting-notes/scope/actionSources.js';
import { evolutionFamilies, type EvolutionInput } from '../../../scripts/knowledge/scope/evolutionGraph.js';
import { eligibleSubject } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';

export type SubjectInput = Pick<EvolutionInput, 'workspace' | 'runs'> & {
  docs: (EvolutionInput['docs'][number] & { nodes: BusinessNode[] })[];
  facts: StageEndpoint[];
  about?: {
    workspace: string;
    meeting: string;
    key: string;
    entity: string;
    at: string;
    quote: string;
    turns: number[];
  }[];
  anchors: Awaited<ReturnType<typeof readActionAnchors>>;
  catalog: (BusinessScope & { workspace: string; createdAt?: string })[];
  reservations: { name: string; owner: string | null }[];
  deny: ReadonlySet<string>;
};
type Action = { key: string; at?: string; direct: boolean };
type Evidence = {
  meeting: string;
  when: string;
  family: string;
  fact: StageEndpoint;
  quote: string;
  name: string;
  kind: BusinessScope['kind'];
  near: boolean;
  turn: number;
  actions: Action[];
  links: { key: string; at?: string }[];
};
type Proposal =
  | { meeting: string; scope: string }
  | { meeting: string; kind: BusinessScope['kind']; name: string };
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const compact = (s: string) => norm(s).replace(/\s+/g, '');
const identity = (r: Evidence) => JSON.stringify([r.fact.entity, r.kind, r.name]);

function grounded(input: SubjectInput) {
  const { workspace } = input;
  const docs = input.docs.filter((d) => d.workspace === workspace);
  const families = evolutionFamilies(docs);
  const rows: Evidence[] = [];
  const reachable = { first: new Set<string>(), back: new Set<string>() };
  for (const d of docs) {
    const facts = input.facts.filter((f) => f.workspaceId === workspace && f.meetingId === d.id);
    const text = norm(d.text.replace(/<!--[\s\S]*?-->/g, ' '));
    const locate = sourceLocator(d.text);
    const marks = input.anchors.filter((a) => a.workspace === workspace && a.meeting === d.id);
    const actions = d.nodes.flatMap((n) => {
      if (
        !n.originalAction ||
        !n.sourceText ||
        !n.quote ||
        !['mn.decision', 'mn.commitment'].includes(n.kind)
      )
        return [];
      const anchors = marks.filter((a) => a.key === n.key);
      const hit = locate(
        n.quote,
        anchors.flatMap((a) => a.turns ?? []),
      );
      if (!hit) return [];
      const at = anchors.every((a) => a.at)
        ? anchors
            .map((a) => a.at!)
            .sort()
            .at(-1)
        : undefined;
      return [{ turn: hit.turn, key: n.key, at, quote: compact(n.quote) }];
    });
    if (actions.length) reachable.back.add(d.id);
    const cutoff = input.runs.get(d.id);
    if (cutoff && d.when && d.when <= cutoff && actions.some((a) => a.at && a.at <= cutoff))
      reachable.first.add(d.id);
    if (!facts.length) continue;
    const links = (input.about ?? []).flatMap((l) => {
      if (l.workspace !== workspace || l.meeting !== d.id || !l.quote || !locate(l.quote, l.turns)) return [];
      const a = actions.find((a) => a.key === l.key);
      if (!a) return [];
      return [{ key: a.key, entity: l.entity, at: a.at && l.at ? (a.at > l.at ? a.at : l.at) : undefined }];
    });
    for (const f of facts) {
      if (!f.id || !f.entity || !f.name || !f.quote || !eligibleSubject(f.name, text, f.quote)) continue;
      const hit = locate(f.quote, f.turns);
      if (!hit) continue;
      const name = norm(f.name),
        quote = compact(f.quote);
      const onTurn = actions
        .filter((a) => a.turn === hit.turn)
        .map((a) => ({
          key: a.key,
          at: a.at,
          direct:
            quote.includes(compact(name)) &&
            a.quote.includes(compact(name)) &&
            (quote.includes(a.quote) || a.quote.includes(quote)),
        }));
      rows.push({
        meeting: d.id,
        when: d.when,
        family: families.get(d.id) ?? d.id,
        fact: f,
        name,
        quote,
        kind: f.entityType === 'project' ? 'project' : 'client',
        turn: hit.turn,
        near: compact(hit.context).includes(compact(name)),
        actions: onTurn,
        links: links.filter((l) => l.entity === f.entity),
      });
    }
  }
  return { evidence: rows, reachable };
}

// Ground the path evidence before looking at the catalog. Only Scope proposals use
// the directory. Co-occurrence alone cannot establish a role or a causal relation.
export function branchSubjects(input: SubjectInput) {
  if (!input.workspace) throw Error('workspace required');
  const { evidence, reachable } = grounded(input);
  const catalog = input.catalog.filter((s) => s.workspace === input.workspace);
  const aliases = (s: BusinessScope) => [s.name, ...(s.aliases ?? [])].map(norm).filter((n) => n.length >= 2);
  const groups = new Map<string, Evidence[]>();
  const possible = evidence.flatMap((r) => {
    const collisions = catalog.filter((s) => s.entityId === r.fact.entity || aliases(s).includes(r.name));
    const s = collisions[0];
    if (
      collisions.length > 1 ||
      (s &&
        (s.kind !== r.kind ||
          norm(s.name) !== r.name ||
          s.status !== 'active' ||
          (s.entityId && s.entityId !== r.fact.entity) ||
          input.deny.has(r.meeting + ':' + s.id)))
    )
      return [];
    // Reservations and current aliases can only veto, never supply a historical name or identity.
    if (input.reservations.some((b) => norm(b.name) === r.name && (!s || s.id !== b.owner))) return [];
    if (!s && catalog.some((other) => aliases(other).some((n) => r.name.includes(n) || n.includes(r.name))))
      return [];
    const key = identity(r);
    const bucket = groups.get(key) ?? [];
    bucket.push(r);
    groups.set(key, bucket);
    return [{ r, s }];
  });
  function pass(first: boolean) {
    const result = {
      mention: [] as Proposal[],
      near: [] as Proposal[],
      action: [] as Proposal[],
      direct: [] as Proposal[],
      linked: [] as Proposal[],
      combined: [] as Proposal[],
      actor: [] as Proposal[],
      repeatedActor: [] as Proposal[],
      repeatedObject: [] as Proposal[],
      repeatedBoth: [] as Proposal[],
    };
    const seen = new Set<string>();
    for (const { r, s } of possible) {
      const cutoff = input.runs.get(r.meeting);
      if (first && (!cutoff || !r.when || r.when > cutoff)) continue;
      const late = first && s && (!s.createdAt || s.createdAt >= r.when);
      const timely = (at?: string) => !first || !!(at && at <= cutoff!);
      if (!timely(r.fact.createdAt)) continue;
      const prior = (p: Evidence) => !first || !!(p.when && p.when < r.when);
      if (
        evidence.some(
          (p) =>
            (p.name === r.name || p.fact.entity === r.fact.entity) &&
            identity(p) !== identity(r) &&
            (p.meeting === r.meeting || prior(p)) &&
            timely(p.fact.createdAt),
        )
      )
        continue;
      const peers = groups
        .get(identity(r))!
        .filter(
          (p) =>
            p.family !== r.family &&
            p.quote !== r.quote &&
            p.fact.id !== r.fact.id &&
            prior(p) &&
            timely(p.fact.createdAt),
        );
      const proposal = s
        ? { meeting: r.meeting, scope: s.id }
        : { meeting: r.meeting, kind: r.kind, name: r.fact.name };
      // A later directory can veto a reserved name, but cannot supply its ID at intake.
      // Test grammatical subjects against the same procedure on objects, holding exposure fixed.
      const named = (p: Evidence) =>
        p.kind === 'client' &&
        p.fact.side === r.fact.side &&
        p.quote.includes(compact(p.name)) &&
        !!p.when &&
        !!p.fact.createdAt &&
        p.fact.createdAt >= p.when &&
        timely(p.fact.createdAt);
      const independent = (a: Evidence, b: Evidence) =>
        a.fact.id !== b.fact.id && !a.quote.includes(b.quote) && !b.quote.includes(a.quote);
      if (named(r)) {
        const actors = groups.get(identity(r))!.filter(named);
        const sources = peers.filter((p) => named(p) && independent(r, p));
        const emit = (mode: 'actor' | 'repeatedActor' | 'repeatedObject' | 'repeatedBoth') => {
          const key = JSON.stringify([mode, r.meeting, identity(r)]);
          if (seen.has(key)) return;
          result[mode].push(late ? { meeting: r.meeting, kind: r.kind, name: r.fact.name } : proposal);
          seen.add(key);
        };
        if (sources.length && r.fact.side === 'subject') emit('actor');
        for (const other of actors) {
          if (other.meeting !== r.meeting || other.turn === r.turn || !independent(r, other)) continue;
          const priorRows = sources.filter((p) => independent(p, other));
          if (!priorRows.length) continue;
          if (r.fact.side === 'object') {
            emit('repeatedObject');
            break;
          }
          emit('repeatedActor');
          if (
            priorRows.some((p) =>
              priorRows.some((q) => q.meeting === p.meeting && q.turn !== p.turn && independent(p, q)),
            )
          ) {
            emit('repeatedBoth');
            break;
          }
        }
      }
      if (late) continue;
      for (const mode of ['mention', 'near', 'action', 'direct', 'linked', 'combined'] as const) {
        const key = JSON.stringify([mode, r.meeting, identity(r)]);
        const qualifies = (p: Evidence) => {
          if (mode === 'mention') return true;
          if (mode === 'near') return p.near;
          if (mode === 'linked' || mode === 'combined') {
            if (p.links.some((l) => timely(l.at))) return true;
            if (mode === 'linked') return false;
          }
          return p.near && p.actions.some((a) => timely(a.at) && (mode !== 'direct' || a.direct));
        };
        if (seen.has(key) || !qualifies(r) || !peers.some(qualifies)) continue;
        result[mode].push(proposal);
        seen.add(key);
      }
    }
    return result;
  }
  return { evidence, reachable, first: pass(true), back: pass(false) };
}

export function compareEndpoints(
  rows: Evidence[],
  paths: { meeting: string; prior: string; start: string; end: string }[],
) {
  const stats = {
    total: paths.length,
    shared: 0,
    near: 0,
    oneAction: 0,
    linked: 0,
    combined: 0,
    oneLink: 0,
    action: 0,
    changedSide: 0,
    direct: 0,
  };
  const onNode = (r: Evidence, key: string) =>
    r.links.some((l) => l.key === key) || (r.near && r.actions.some((a) => a.key === key));
  for (const p of paths) {
    const now = rows.filter((r) => r.meeting === p.meeting);
    const then = rows.filter((r) => r.meeting === p.prior);
    const common = now.flatMap((a) =>
      then
        .filter((b) => identity(a) === identity(b) && a.quote !== b.quote && a.family !== b.family)
        .map((b) => ({ a, b })),
    );
    if (common.length) stats.shared++;
    if (common.some(({ a, b }) => onNode(a, p.start) && onNode(b, p.end))) stats.combined++;
    if (
      common.some(
        ({ a, b }) => a.links.some((l) => l.key === p.start) || b.links.some((l) => l.key === p.end),
      )
    )
      stats.oneLink++;
    if (
      common.some(
        ({ a, b }) => a.links.some((l) => l.key === p.start) && b.links.some((l) => l.key === p.end),
      )
    )
      stats.linked++;
    const near = common.filter(({ a, b }) => a.near && b.near);
    if (near.length) stats.near++;
    if (
      near.some(
        ({ a, b }) => a.actions.some((x) => x.key === p.start) || b.actions.some((x) => x.key === p.end),
      )
    )
      stats.oneAction++;
    const aligned = near.filter(
      ({ a, b }) => a.actions.some((x) => x.key === p.start) && b.actions.some((x) => x.key === p.end),
    );
    if (aligned.length) stats.action++;
    if (aligned.some(({ a, b }) => a.fact.side !== b.fact.side)) stats.changedSide++;
    if (
      aligned.some(
        ({ a, b }) =>
          a.actions.some((x) => x.key === p.start && x.direct) &&
          b.actions.some((x) => x.key === p.end && x.direct),
      )
    )
      stats.direct++;
  }
  return stats;
}
