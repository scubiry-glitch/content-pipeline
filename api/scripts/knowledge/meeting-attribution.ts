import { evidencePairs, stageStatements } from '../../src/modules/meeting-notes/scope/attribution.js';
import { spokenDirectory } from '../../src/modules/meeting-notes/scope/spokenParties.js';
import type { BusinessScope, BusinessMeeting } from '../../src/modules/meeting-notes/scope/businessScope.js';
type Doc = BusinessMeeting & { workspace: string };
type Ref = { meetingId: string; scopeId: string; kind: string };
const norm = (v: string) => v.normalize('NFKC').trim().toLowerCase();
// Diagnostic upper bound for the masked verification path. Neither the
// nomination nor pair construction receives a reference or a learned ranking.
export function pairReach(
  ws: string,
  input: (Doc & { candidates: string[] })[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  protectedNames: string[],
  refs: Ref[],
) {
  const docs = input.filter((d) => ws && d.workspace === ws);
  const ids = catalog.map((s) => s.id);
  const candidates = evidencePairs(
    ws,
    docs.map((d) => ({ ...d, candidates: ids })),
    catalog,
    deny,
    protectedNames,
  );
  const directory = (['project', 'client'] as const).flatMap(
    (k) => spokenDirectory(catalog, protectedNames, k).parties,
  );
  // These relaxed directories are diagnostic controls only. No proposal is made from them.
  const unprotected = (['project', 'client'] as const).flatMap(
    (k) => spokenDirectory(catalog, [], k).parties,
  );
  const alone = catalog.flatMap((s) => spokenDirectory([s], [], s.kind).parties);
  const bodies = new Map(docs.map((d) => [d.id, stageStatements(d).join('。')]));
  const score = (kind?: BusinessScope['kind']) => {
    const result = {
      meetings: docs.length,
      known: 0,
      literal: 0,
      safe: 0,
      protectedOnly: 0,
      sharedName: 0,
      unusable: 0,
      namedAction: 0,
      withAction: 0,
      available: 0,
      nominated: 0,
      linked: 0,
      direct: 0,
      offered: 0,
      noReference: 0,
    };
    for (const d of docs) {
      const actual = refs.filter(
        (r) => r.meetingId === d.id && (!kind || r.kind === kind) && !deny.has(d.id + ':' + r.scopeId),
      );
      const rows = candidates.filter(
        (p) => p.meeting === d.id && (!kind || catalog.some((s) => s.id === p.scope && s.kind === kind)),
      );
      const offered = rows.some((p) => d.candidates.includes(p.scope));
      if (offered) result.offered++;
      if (!actual.length) {
        if (offered) result.noReference++;
        continue;
      }
      result.known++;
      const body = bodies.get(d.id)!;
      const affected = (s: BusinessScope) => s.status === 'active' && actual.some((t) => t.scopeId === s.id);
      const literal = catalog.some(
        (s) => affected(s) && [s.name, ...(s.aliases ?? [])].some((n) => norm(n) && body.includes(norm(n))),
      );
      if (literal) result.literal++;
      const matchesName = (p: (typeof directory)[number]) => affected(p.s) && p.locate(body);
      const present = directory.filter(matchesName);
      if (present.length) {
        result.safe++;
        const actions = d.nodes.flatMap((n) =>
          n.key && n.sourceText && ['mn.commitment', 'mn.decision'].includes(n.kind)
            ? [norm(n.sourceText)]
            : [],
        );
        if (actions.length) result.withAction++;
        if (present.some((p) => actions.some(p.locate))) result.namedAction++;
      } else if (literal) {
        if (unprotected.some(matchesName)) result.protectedOnly++;
        else if (alone.some(matchesName)) result.sharedName++;
        else result.unusable++;
      }
      const matches = rows.filter((p) => actual.some((r) => r.scopeId === p.scope));
      if (matches.length) result.available++;
      const nominated = matches.filter((p) => d.candidates.includes(p.scope));
      if (nominated.length) result.nominated++;
      if (nominated.some((p) => p.linked)) result.linked++;
      if (nominated.some((p) => p.direct && p.linked)) result.direct++;
    }
    return result;
  };
  return { all: score(), client: score('client'), project: score('project') };
}
