import {
  traceActions,
  readActionAnchors,
  chooseSources,
} from '../../src/modules/meeting-notes/scope/actionSources.js';
import { compileDossiers } from '../../src/modules/meeting-notes/scope/projectDossier.js';
import { dossierReport } from './meeting-dossier.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';

type Input = Parameters<typeof traceActions>;
type Index = Parameters<typeof compileDossiers>[1];
type Reference = { meetingId: string; scopeId: string; kind: string };
type Claim = ReturnType<typeof chooseSources>[number];
type Link = Awaited<ReturnType<typeof traceActions>>['links'][number];
type Selection = { meeting: string; scope: string };

export function sourceReport<T extends { covered: number }>(
  sample: string[],
  links: Link[],
  prediction: ReturnType<ReturnType<typeof compileDossiers>>[],
  refs: Reference[],
  deny: ReadonlySet<string>,
  first: boolean,
  score: (ids: string[], extra: Selection[]) => T,
  graph?: (sample: string[], first: boolean, open: ReadonlySet<string>, chosen: Claim[]) => unknown,
) {
  const open = new Set(sample.filter((id) => !score([id], []).covered));
  const eligible = links.filter((t) => sample.includes(t.meeting) && !deny.has(t.meeting + ':' + t.scope));
  const actual = new Map<string, Set<string>>();
  for (const r of refs) {
    if (!sample.includes(r.meetingId) || deny.has(r.meetingId + ':' + r.scopeId)) continue;
    const key = r.meetingId + ':' + r.kind;
    const group = actual.get(key) ?? new Set<string>();
    group.add(r.scopeId);
    actual.set(key, group);
  }
  const measure = (input: Claim[], kind: string) => {
    const pairs = new Map(input.filter((t) => t.kind === kind).map((t) => [t.meeting + ':' + t.scope, t]));
    const result = {
      meetings: new Set([...pairs.values()].map((t) => t.meeting)).size,
      pairs: pairs.size,
      hit: 0,
      conflict: 0,
      unknown: 0,
      ambiguous: 0,
      addedHit: 0,
      addedConflict: 0,
      addedUnknown: 0,
      addedAmbiguous: 0,
    };
    for (const t of pairs.values()) {
      const targets = actual.get(t.meeting + ':' + kind);
      const status = !targets
        ? 'unknown'
        : kind === 'project' && targets.size !== 1
          ? 'ambiguous'
          : targets.has(t.scope)
            ? 'hit'
            : 'conflict';
      result[status]++;
      if (open.has(t.meeting))
        result[
          status === 'unknown'
            ? 'addedUnknown'
            : status === 'hit'
              ? 'addedHit'
              : status === 'ambiguous'
                ? 'addedAmbiguous'
                : 'addedConflict'
        ]++;
    }
    return result;
  };
  const valid = eligible.filter((t) => !first || t.existing);
  const own = chooseSources(eligible, first).filter((t) => open.has(t.meeting));
  const archive = dossierReport(prediction, sample, refs, deny, score);
  const proposed: Claim[] = prediction.flatMap((t) =>
    t.accepted && open.has(t.meeting) && !deny.has(t.meeting + ':' + t.accepted)
      ? [{ kind: 'project' as const, meeting: t.meeting, scope: t.accepted }]
      : [],
  );
  const combined = [...own, ...proposed];
  const unambiguous = combined.filter(
    (t) =>
      t.kind !== 'project' ||
      !combined.some((p) => p.meeting === t.meeting && p.kind === 'project' && p.scope !== t.scope),
  );
  const chosen = [...new Map(unambiguous.map((t) => [t.meeting + ':' + t.scope, t])).values()];
  const projectChoices = chosen.filter((t) => t.kind === 'project');
  const base = score(sample, []);
  const afterProjects = score(sample, projectChoices);
  // Existing workline scoring accepts only project extras. Count actual
  // client additions separately and take the union for meeting coverage.
  const covered = base.covered + new Set(chosen.map((t) => t.meeting)).size;
  if (afterProjects.covered !== base.covered + projectChoices.length) throw Error('source coverage mismatch');
  const levels = (kind: string) => ({
    any: measure(valid, kind),
    direct: measure(
      valid.filter((l) => l.direct && l.focused),
      kind,
    ),
    agenda: measure(
      valid.filter((l) => l.agenda),
      kind,
    ),
    classified: measure(
      valid.filter((l) => l.classified),
      kind,
    ),
    verified: measure(
      valid.filter((l) => l.verified),
      kind,
    ),
    action: measure(own, kind),
    selected: measure(chosen, kind),
  });
  return {
    ...(graph ? { forest: graph(sample, first, open, chosen) } : {}),
    open: open.size,
    covered,
    afterProjects,
    archive: {
      sources: archive.sources,
      projects: archive.archives,
      available: archive.available,
      accepted: archive.accepted,
    },
    project: levels('project'),
    client: levels('client'),
  };
}
export async function sourceReplay<T extends { covered: number }>(
  db: SuggestDb,
  ws: string,
  index: Index,
  docs: Input[1],
  scopes: Input[2],
  deny: Input[3],
  protectedNames: Input[4],
  refs: Reference[],
  score: (first: boolean, ids: string[], extra: Selection[]) => T,
  judge: Input[6],
  forest = false,
  contrast = false,
) {
  const anchors = await readActionAnchors(
    db,
    ws,
    docs.filter((d) => d.workspace === ws).map((d) => d.id),
  );
  const { links, stats } = await traceActions(ws, docs, scopes, deny, protectedNames, anchors, judge);
  const keys = new Set(
    links
      .filter((t) => t.kind === 'project' && t.verified)
      .map((t) => t.meeting + ':' + t.scope + ':' + t.key),
  );
  const model = compileDossiers(ws, index, docs, scopes, deny, [], new Set(), (m, s, k) =>
    keys.has(m + ':' + s + ':' + k),
  );
  const frozen = (first: boolean) =>
    index.cards.rows.filter((r) => !score(first, [r.id], []).covered).map((r) => model(r.id, first));
  const graph = forest
    ? (await import('./meeting-forest.js')).forestReplay(
        ws,
        index,
        scopes,
        deny,
        links.filter((t) => t.kind === 'project' && t.verified),
        refs,
        score,
        contrast
          ? await (
              await import('./meeting-boundaries.js')
            ).readBoundaryReviews(
              db,
              ws,
              index.cards.rows.map((r) => r.id),
            )
          : undefined,
      )
    : undefined;
  const arrival = frozen(true),
    back = frozen(false);
  return (ids: string[]) => ({
    stats: {
      ...stats,
      candidates: links.length,
      rechecked: links.filter((t) => t.classified).length,
      verified: links.filter((t) => t.verified).length,
    },
    first: sourceReport(
      ids,
      links,
      arrival,
      refs,
      deny,
      true,
      (sample, extra) => score(true, sample, extra),
      graph,
    ),
    back: sourceReport(
      ids,
      links,
      back,
      refs,
      deny,
      false,
      (sample, extra) => score(false, sample, extra),
      graph,
    ),
  });
}
