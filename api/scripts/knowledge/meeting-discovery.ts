import { workEvidence } from '../../src/modules/meeting-notes/scope/workProfiles.js';
import { deliveryEvidence } from '../../src/modules/meeting-notes/scope/deliveryEvidence.js';
import type { Client } from 'pg';
import { loadSameMeetingMap } from '../../src/modules/meeting-notes/dedupe/sameMeetingRepository.js';
import {
  type SubjectClaim,
  discoverScopes,
  meetingFamilies,
  readScopeDiscovery,
} from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import type { BusinessMeeting, BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';

type Discovery = ReturnType<typeof discoverScopes>;
type Comparison = Discovery & {
  hidden: Discovery;
  work: {
    claims: SubjectClaim[];
    rows: ReturnType<typeof workEvidence>;
    reserved: string[];
    protectedNames: string[];
  };
  screened?: Discovery;
  hiddenScreened?: Discovery;
  roles?:
    | Awaited<ReturnType<typeof checkRoles>>['stats']
    | Awaited<ReturnType<typeof deliveryEvidence>>['stats'];
  delivery?: Awaited<ReturnType<typeof deliveryEvidence>>['links'];
};
export type Growth = ReturnType<typeof discoverScopes>['arrival'];
export async function familiesForReplay(db: Client, ws: string, docs: { id: string; text: string }[]) {
  return meetingFamilies(docs, await loadSameMeetingMap(db, [ws]));
}
export async function replayDiscovery(
  db: Client,
  ws: string,
  docs: BusinessMeeting[],
  catalog: BusinessScope[],
  roleRoot?: string,
  deliveryRoot?: string,
  deny: ReadonlySet<string> = new Set(),
): Promise<Comparison> {
  const { readTypedMeetingSubjects } = await import('../../src/modules/content-library/index.js');
  const facts = await readTypedMeetingSubjects(
    db,
    ws,
    docs.map((m) => m.id),
  );
  const { claims, reserved, protectedNames } = await readScopeDiscovery(db, ws, docs, facts);
  const work = { claims, rows: workEvidence(ws, docs, facts), reserved, protectedNames };
  const raw = discoverScopes(ws, docs, claims, catalog, reserved);
  const hidden = discoverScopes(ws, docs, claims, [], protectedNames);
  if (roleRoot && deliveryRoot) throw Error('select one role experiment');
  if (!roleRoot && !deliveryRoot) return { ...raw, hidden, work };
  const { localEvidenceJudge } = await import('./scope-judgment.js');
  const checks = deliveryRoot
    ? await deliveryEvidence(
        docs,
        catalog,
        [...raw.arrival, ...raw.backfill, ...hidden.arrival, ...hidden.backfill],
        deny,
        (statements) => localEvidenceJudge(deliveryRoot, statements, 'delivery'),
      )
    : await checkRoles(
        docs,
        { arrival: [...raw.arrival, ...hidden.arrival], backfill: [...raw.backfill, ...hidden.backfill] },
        (cases) => localEvidenceJudge(roleRoot!, cases, true),
      );
  return {
    ...raw,
    hidden,
    work,
    roles: checks.stats,
    delivery: 'links' in checks ? checks.links : undefined,
    screened: discoverScopes(ws, docs, claims, catalog, reserved, checks.allowed),
    hiddenScreened: discoverScopes(ws, docs, claims, [], protectedNames, checks.allowed),
  };
}

// A separate blind run never receives the catalog. Recover only unambiguous names for evaluation.
export function scoreRediscovery(
  rows: Growth,
  catalog: BusinessScope[],
  refs: { meetingId: string; scopeId: string; kind: string }[],
  deny: ReadonlySet<string>,
) {
  const result = { matched: 0, different: 0, noReference: 0, noGroup: 0, excluded: 0 };
  const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
  for (const r of rows) {
    const matches = catalog.filter(
      (s) => s.kind === r.kind && [s.name, ...(s.aliases ?? [])].map(norm).includes(norm(r.name)),
    );
    if (matches.length !== 1 || matches[0].status !== 'active') {
      result.noGroup++;
      continue;
    }
    const scope = matches[0].id;
    if (deny.has(r.meeting + ':' + scope)) {
      result.excluded++;
      continue;
    }
    const known = refs.filter((t) => t.meetingId === r.meeting && t.kind === r.kind);
    if (!known.length) result.noReference++;
    else if (known.some((t) => t.scopeId === scope)) result.matched++;
    else result.different++;
  }
  return result;
}

export async function checkRoles(
  docs: BusinessMeeting[],
  groups: { arrival: Growth; backfill: Growth },
  judge: (cases: unknown[]) => Promise<string[]>,
) {
  const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
  const lookup = new Map(docs.map((m) => [m.id, m]));
  const cases = new Map<string, unknown>();
  const key = (id: string, n: string) => JSON.stringify([id, norm(n)]);
  for (const r of [...groups.arrival, ...groups.backfill]) {
    if (r.kind !== 'client') continue;
    for (const id of r.evidence) {
      const m = lookup.get(id);
      if (!m || cases.has(key(id, r.name))) continue;
      const n = norm(r.name);
      const facts = m.nodes
        .filter((t) => ['mn.decision', 'mn.commitment'].includes(t.kind) && norm(t.text).includes(n))
        .slice(0, 5)
        .map((t) => [t.kind === 'mn.decision' ? '决策' : '承诺', t.text.slice(0, 115)]);
      const text = norm(m.text);
      const at = text.indexOf(n);
      if (facts.length && at >= 0)
        cases.set(key(id, n), {
          机构: n,
          目标: m.goals.join(' ').slice(0, 120),
          事项: facts,
          原文: text.slice(Math.max(0, at - 32), at + 65),
        });
    }
  }
  const rows = [...cases.entries()].sort(([a], [b]) => a.localeCompare(b));
  const labels = await judge(rows.map(([, v]) => v));
  const yes = new Set<string>();
  let other = 0;
  rows.forEach(([k], i) => {
    if (labels.length !== rows.length) return;
    if (labels[i] === 'A' || labels[i] === 'B') yes.add(k);
    if (labels[i] === 'C') other++;
  });
  return {
    allowed: (id: string, n: string) => yes.has(key(id, n)),
    stats: { checked: rows.length, active: yes.size, other, unknown: rows.length - yes.size - other },
  };
}
