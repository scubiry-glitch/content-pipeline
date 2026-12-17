import type { StageEndpoint, StageRelation } from '../../content-library/index.js';
import type { MeetingClue } from './subjectGrowth.js';
import { eligibleSubject } from './scopeDiscovery.js';
import { sourceLocator } from './actionSources.js';

type Run = { workspace: string; meeting: string; at: string; runId?: string; title?: string };
export type CompanyEvidence = {
  workspace: string;
  meeting: string;
  at: string;
  name: string;
  // An endpoint without an anchored quote can veto a match but cannot identify the company.
  identities: { entity: string; type: string; name: string }[];
  source?: { entity: string; key: string; quote: string };
  title: string;
  heading: boolean;
  statements: string[];
};
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const compact = (s: string) => norm(s).replace(/[\p{P}\p{S}\s]/gu, '');
const veto =
  /仅作参考|作为参考|仅供参考|不参与|不涉及|终止合作|不再合作|退出合作|仅提及|举例|例如|比如|竞品对比|备选|不属于|无关/;
export function companyNames(endpoints: StageEndpoint[]) {
  return new Set(
    endpoints
      .filter((e) => e.entityType === 'company' && e.side === 'subject' && e.entity && e.name)
      .map((e) => norm(e.name))
      .filter((n) => n.length >= 3 && eligibleSubject(n, n)),
  );
}

// Index the two sides separately. Names from the overall input only narrow
// the text scan. The actual witness must be visible in the arrival prefix.
export function companyEvidence(
  workspace: string,
  meetings: MeetingClue[],
  runs: Run[],
  facts: StageRelation[],
  endpoints: StageEndpoint[],
) {
  const out: CompanyEvidence[] = [];
  if (!workspace) return out;
  const docs = new Map(meetings.map((m) => [m.id, m]));
  const names = companyNames(endpoints.filter((e) => e.workspaceId === workspace));
  const byId = new Map(facts.filter((f) => f.workspaceId === workspace).map((f) => [f.id, f]));
  for (const r of runs) {
    const m = docs.get(r.meeting);
    if (r.workspace !== workspace || !m?.ingestedAt || !r.runId || !r.at || r.at < m.ingestedAt) continue;
    const title = norm(r.title ?? '');
    const local = endpoints.filter((e) => {
      const f = byId.get(e.id);
      return (
        e.workspaceId === workspace &&
        e.meetingId === m.id &&
        e.entity &&
        e.name &&
        e.id &&
        f &&
        f.meetingId === m.id &&
        f.runId === r.runId &&
        f.createdAt >= m.ingestedAt! &&
        f.createdAt <= r.at &&
        f[e.side] === e.name
      );
    });
    const identities = local.map((e) => ({ entity: e.entity, name: norm(e.name), type: e.entityType }));
    const text = m.text.replace(/<!--[\s\S]*?(?:-->|$)/gu, ' ');
    const body = norm(text)
      .split(/[。!?;\n]/)
      .map((t) => t.trim());
    let locate: ReturnType<typeof sourceLocator> | undefined, raw: typeof locate;
    for (const n of names) {
      const present = local.filter((e) => norm(e.name) === n);
      const heading = eligibleSubject(n, title, title) && !veto.test(title);
      if (!heading && !present.length) continue;
      const lines = body.filter((t) => t.includes(n) && (!title || title === n || !t.includes(title)));
      const statements = [
        ...new Set(
          lines
            .filter(
              (t) => eligibleSubject(n, t, t) && compact(t).length >= compact(n).length + 4 && !veto.test(t),
            )
            .map(compact),
        ),
      ];
      const ok =
        statements.length >= 2 &&
        !veto.test(title) &&
        !lines.some((t) => /不参与|不涉及|终止合作|不再合作|退出合作/.test(t));
      const item: CompanyEvidence = {
        workspace,
        meeting: m.id,
        at: r.at,
        name: present[0]?.name ?? n,
        identities,
        title,
        heading: heading && ok,
        statements,
      };
      if (ok)
        for (const e of present) {
          const f = byId.get(e.id)!;
          if (
            e.side !== 'subject' ||
            e.entityType !== 'company' ||
            !f.object ||
            !f.predicate ||
            !f.quote ||
            e.quote !== f.quote ||
            !eligibleSubject(n, norm(f.quote), f.quote) ||
            veto.test(f.quote)
          )
            continue;
          locate ??= sourceLocator(text);
          raw ??= text === m.text ? locate : sourceLocator(m.text);
          const hit = locate(f.quote, f.turns);
          if (!hit || raw(f.quote, f.turns)?.turn !== hit.turn || veto.test(hit.context)) continue;
          if (!statements.some((s) => s.includes(compact(f.quote)) || compact(f.quote).includes(s))) continue;
          item.source = { entity: e.entity, key: e.id, quote: f.quote };
          break;
        }
      out.push(item);
    }
  }
  return out;
}

type Scope = {
  id: string;
  name: string;
  parentId?: string | null;
  deliveryOrigin?: boolean;
  kind: string;
  status: string;
  entityId?: string | null;
  ownerEntity?: string;
};
// Only the original heading establishes focus. An untitled fact can help
// resolve an existing identity but never receives a label by association.
export function focusedCompanies(
  rows: CompanyEvidence[],
  families: ReadonlyMap<string, string>,
  scopes: Scope[],
  reserved: { name: string; person?: boolean }[],
  permitted: (meeting: string, name: string, entity: string) => boolean,
  compatible: (a: CompanyEvidence, b: CompanyEvidence) => boolean,
) {
  const result: { meeting: string; name: string; entity: string }[] = [];
  const ids = rows.flatMap((r) => r.identities);
  const names = [...scopes, ...reserved.filter((x) => !x.person), ...ids].map((x) => norm(x.name));
  const people = [...new Set(reserved.filter((x) => x.person).map((x) => compact(x.name)))];
  const filtered = rows.map((r) => {
    const key = compact(r.name);
    const longer = people.filter((p) => p !== key && p.includes(key));
    if (!longer.length) return r;
    // A roster entry may include its employer. A turn naming only that
    // person is not evidence of business with the employer.
    const standalone = (text: string) => !longer.some((p) => compact(text).includes(p));
    const statements = r.statements.filter(standalone);
    const source =
      r.source &&
      standalone(r.source.quote) &&
      statements.length >= 2 &&
      statements.some((t) => t.includes(compact(r.source!.quote)) || compact(r.source!.quote).includes(t))
        ? r.source
        : undefined;
    return { ...r, source, statements, heading: r.heading && standalone(r.title) && statements.length >= 2 };
  });
  const links = new Map<CompanyEvidence, CompanyEvidence[]>();
  for (const focus of filtered) {
    if (!focus.heading) continue;
    const n = norm(focus.name);
    if (names.some((v) => v !== n && v.includes(n))) continue;
    const identities = ids.filter((x) => x.name === n);
    if (
      !identities.length ||
      identities.some((x) => x.type !== 'company' || x.entity !== identities[0].entity)
    )
      continue;
    const entity = identities[0].entity;
    if (ids.some((x) => x.entity === entity && x.name !== n)) continue;
    const target = scopes.find((s) => norm(s.name) === n);
    if (
      target &&
      (target.kind !== 'client' || target.status !== 'active' || scopes.some((s) => s.parentId === target.id))
    )
      continue;
    if (!permitted(focus.meeting, n, entity)) continue;
    const needPair = !target || target.deliveryOrigin;
    const origins = filtered.filter(
      (r) =>
        r.source?.entity === entity &&
        norm(r.name) === n &&
        (!needPair || r.heading) &&
        families.get(r.meeting) !== families.get(focus.meeting) &&
        !focus.statements.some(
          (t) => t.includes(compact(r.source!.quote)) || compact(r.source!.quote).includes(t),
        ) &&
        focus.statements.some((t) => !r.statements.includes(t)) &&
        r.statements.some((t) => !focus.statements.includes(t)) &&
        permitted(r.meeting, n, entity),
    );
    for (const origin of origins) {
      if (!needPair) {
        result.push({ meeting: focus.meeting, name: origin.name, entity });
        break;
      }
      const peers = links.get(origin) ?? [];
      peers.push(focus);
      links.set(origin, peers);
    }
  }
  // A pending group can overlap a different meeting verified against the
  // very same source. A peer never stands in for the source or attests to a new name.
  for (const [origin, peers] of links) {
    const shared = peers.filter((f) => compatible(f, origin));
    if (!shared.length) continue;
    const entity = origin.source!.entity;
    result.push({ meeting: origin.meeting, name: origin.name, entity });
    for (const focus of peers) {
      if (!shared.some((s) => s === focus || families.get(s.meeting) !== families.get(focus.meeting)))
        continue;
      result.push({ meeting: focus.meeting, name: origin.name, entity });
    }
  }
  return result;
}
