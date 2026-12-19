import { ownerIds, uniqueOwners } from './subjectRouting.js';
import { createHash } from 'node:crypto';
import { topicKey } from './engine.js';
import type { RoutingCandidate } from './ruleRouting.js';

export type Evidence = RoutingCandidate;
export interface Concept {
  id: string;
  name: string;
  axis: string;
}
export interface Issue {
  id: string;
  label: string;
  aliases: string[];
  groups: Concept[];
  origins?: string[];
}
export interface Catalog {
  subjects: { id: string; name: string }[];
  issues: Issue[];
}
export interface AggregateLine {
  key: string;
  label: string;
  topicId: string | null;
  subjects: string[];
  fixed: boolean;
  members: { node: Evidence; origins: string[]; memberIds?: string[] }[];
  facet?: string;
}
export interface ReviewRef {
  kind: Evidence['kind'];
  id: string;
  origins: string[];
  memberIds?: string[];
  reason: 'subject' | 'topic' | 'protected';
}
export const sourceKey = (n: { kind: string; id: string }) => JSON.stringify([n.kind, n.id]);
const unique = (items: string[]) => [...new Set(items)].sort();
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const ordered = (lines: AggregateLine[]) => [...lines].sort((a, b) => cmp(a.key, b.key));
const larger = (a: AggregateLine, b: AggregateLine) => b.members.length - a.members.length || cmp(a.key, b.key);
const generic = (label: string) =>
  /^(?:综合(?:进展|推进|事项|议题|情况|汇总)?|其他(?:事项|议题)?|整体推进|未归类(?:文档)?)$/.test(
    topicKey(label)
      .replace(/^\[[^\]]+\]\s*/, '')
      .split(/\s+·\s+/)
      .at(-1)!,
  );
const norm = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
function identity(...parts: string[]) {
  return 'agg:' + createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
function unionMembers(members: AggregateLine['members']) {
  const map = new Map<string, AggregateLine['members'][number]>();
  for (const member of members) {
    const key = sourceKey(member.node);
    const prior = map.get(key);
    const memberIds = unique([...(prior?.memberIds ?? []), ...(member.memberIds ?? [])]);
    map.set(key, {
      node: member.node,
      origins: unique([...(prior?.origins ?? []), ...member.origins]),
      ...(memberIds.length ? { memberIds } : {}),
    });
  }
  return [...map].sort(([a], [b]) => cmp(a, b)).map(([, m]) => m);
}
function combine(base: AggregateLine, others: AggregateLine[]): AggregateLine {
  const lines = [base, ...others];
  return {
    ...base,
    subjects: unique(lines.flatMap((l) => l.subjects)),
    members: unionMembers(lines.flatMap((l) => l.members)),
  };
}
function byIdentity(lines: AggregateLine[]) {
  const buckets = new Map<string, AggregateLine[]>();
  for (const line of lines) {
    const bucket = buckets.get(line.key) ?? [];
    bucket.push(line);
    buckets.set(line.key, bucket);
  }
  return ordered([...buckets.values()].map(([first, ...others]) => combine(first, others)));
}

/** Only unambiguous, confirmed names/aliases in actual evidence can name a new issue line. */
export function issueMatcher(catalog: Catalog) {
  const names = new Map<string, Set<Issue>>();
  for (const issue of catalog.issues) {
    if (generic(issue.label)) continue;
    for (const name of unique([issue.label, ...issue.aliases].map(norm))) {
      if (!name || generic(name)) continue;
      const found = names.get(name) ?? new Set<Issue>();
      found.add(issue);
      names.set(name, found);
    }
  }
  const dictionary = [...names].filter(([, issues]) => issues.size === 1);
  return (n: Evidence) => {
    const text = norm([n.title, n.goal, n.summary].join('\n'));
    return [
      ...new Set(
        dictionary
          .filter(([name]) => (name.length >= 2 ? text.includes(name) : norm(n.title) === name))
          .map(([, issues]) => [...issues][0]),
      ),
    ].sort((a, b) => cmp(a.id, b.id));
  };
}

export function deriveIssueLines(
  nodes: Evidence[], catalog: Catalog, anchors: AggregateLine[], blocked?: (node: Evidence, topic: string) => boolean,
) {
  const fixedKeys = new Set(anchors.filter((l) => l.fixed).map((l) => l.key));
  const occupied = new Set(anchors.flatMap((l) => l.members.map((m) => sourceKey(m.node))));
  const match = issueMatcher(catalog);
  const subjects = uniqueOwners(catalog.subjects);
  const review: ReviewRef[] = [];
  const lines: AggregateLine[] = [];
  for (const node of nodes) {
    if (occupied.has(sourceKey(node))) continue;
    const owners = unique(ownerIds(node, subjects));
    const issues = owners.length && !node.projectConflict ? match(node).filter(issue => !blocked?.(node, issue.id)) : [];
    let selected = false;
    for (const owner of owners)
      for (const issue of issues) {
        const key = identity(owner, issue.id);
        if (fixedKeys.has(key)) continue;
        selected = true;
        lines.push({
          key,
          topicId: issue.id,
          label: issue.label,
          subjects: [owner],
          fixed: false,
          members: [{ node, origins: [key] }],
        });
      }
    if (!selected) {
      const reason = !owners.length ? 'subject' : issues.length ? 'protected' : 'topic';
      review.push({ kind: node.kind, id: node.id, origins: [], reason });
    }
  }
  const selected = byIdentity([...anchors, ...lines]);
  const sources = new Set([
    ...selected.flatMap((l) => l.members.map((m) => sourceKey(m.node))),
    ...review.map(sourceKey),
  ]);
  if (nodes.some((node) => !sources.has(sourceKey(node)))) throw Error('Issue selection lost source evidence');
  return { lines: selected, review };
}

function facetsOf(n: Evidence) {
  const facets = unique((n.facets ?? []).map(norm).filter((f) => f && !generic(f)));
  if (facets.length) return facets;
  // 115 also uses the first topic in a structured title. A date prefix is not a topic.
  const title = n.title.replace(/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\s*[·：:]\s*/, '');
  const prefix = /^([^·：:]{2,32})\s*[·：:]/u.exec(title)?.[1].trim();
  return prefix && !generic(prefix) ? [norm(prefix)] : [];
}

export function splitLargeLines(lines: AggregateLine[]) {
  return ordered(
    lines.flatMap((line) => {
      if (line.fixed || line.members.length <= 15) return [line];
      const bins = new Map<string, AggregateLine['members']>();
      for (const m of line.members)
        for (const facet of facetsOf(m.node)) {
          const bin = bins.get(facet) ?? [];
          bin.push(m);
          bins.set(facet, bin);
        }
      const solid = [...bins].filter(([, ms]) => ms.length >= 3 && ms.length < line.members.length);
      if (
        solid.length < 2 ||
        new Set(solid.map(([, ms]) => JSON.stringify(ms.map((m) => sourceKey(m.node)).sort()))).size < 2
      )
        return [line];
      const covered = new Set(solid.flatMap(([, ms]) => ms.map((m) => sourceKey(m.node))));
      const pieces = solid.map(([facet, members]) => ({
        ...line,
        key: identity(line.key, 'facet', facet),
        facet,
        label: line.label + ' · ' + facet,
        members,
      }));
      const rest = line.members.filter((m) => !covered.has(sourceKey(m.node)));
      if (rest.length)
        pieces.push({ ...line, key: identity(line.key, 'residual'), facet: '', label: line.label, members: rest });
      return pieces;
    }),
  );
}

export function collectFragments(lines: AggregateLine[]) {
  const groups = new Map<string, AggregateLine[]>();
  const out: AggregateLine[] = [];
  for (const line of lines) {
    if (line.fixed || line.facet !== undefined || !line.topicId) {
      out.push(line);
      continue;
    }
    const key = JSON.stringify([line.topicId, unique(line.subjects)]);
    const group = groups.get(key) ?? [];
    group.push(line);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    group.sort(larger);
    const thin = group.filter(
      (l) => l.members.length <= 2 && !l.members.some((m) => m.node.signalTier === 'high'),
    );
    const kept = group.filter((l) => !thin.includes(l));
    const parent = kept.find((l) => l.members.length > 2) ?? thin.shift();
    if (parent) out.push(combine(parent, thin));
    out.push(...kept.filter((l) => l !== parent));
  }
  return ordered(out);
}

export function mergeCrossSubject(lines: AggregateLine[]) {
  const grouped = new Map<string, AggregateLine[]>(),
    out: AggregateLine[] = [];
  for (const line of lines) {
    if (line.fixed || !line.facet || !line.topicId) {
      out.push(line);
      continue;
    }
    const key = JSON.stringify([line.topicId, line.facet]);
    const group = grouped.get(key) ?? [];
    group.push(line);
    grouped.set(key, group);
  }
  for (const group of grouped.values()) {
    if (unique(group.flatMap((l) => l.subjects)).length < 2) {
      out.push(...group);
      continue;
    }
    const [base, ...rest] = group.sort(larger);
    out.push({ ...combine(base, rest), key: identity('cross', base.topicId!, base.facet!) });
  }
  return ordered(out);
}

export function mergeContained(lines: AggregateLine[]) {
  const kept: AggregateLine[] = [];
  const sets: Set<string>[] = [];
  for (const line of [...lines].sort(larger)) {
    const keys = line.members.map((m) => sourceKey(m.node));
    const idx =
      line.fixed || line.facet !== undefined || !line.topicId || !keys.length
        ? -1
        : kept.findIndex(
            (k, i) =>
              !k.fixed &&
              k.facet === undefined &&
              k.topicId === line.topicId &&
              JSON.stringify(k.subjects) === JSON.stringify(line.subjects) &&
              keys.every((key) => sets[i].has(key)),
          );
    if (idx >= 0) kept[idx] = combine(kept[idx], [line]);
    else {
      kept.push(line);
      sets.push(new Set(keys));
    }
  }
  return ordered(kept);
}

export function splitGenericLines(lines: AggregateLine[], catalog: Catalog) {
  const match = issueMatcher(catalog),
    out: AggregateLine[] = [],
    review: ReviewRef[] = [];
  for (const l of lines) {
    if (l.fixed || !generic(l.label)) {
      out.push(l);
      continue;
    }
    for (const m of l.members) {
      const issues = match(m.node);
      if (!issues.length)
        review.push({
          kind: m.node.kind,
          id: m.node.id,
          origins: m.origins,
          memberIds: m.memberIds,
          reason: 'topic',
        });
      for (const issue of issues)
        out.push({
          ...l,
          key: identity('issue', ...l.subjects, issue.id),
          topicId: issue.id,
          label: issue.label,
          members: [m],
        });
    }
  }
  return { lines: byIdentity(out), review };
}

export function groupConcepts(lines: AggregateLine[], catalog: Catalog) {
  const groups = new Map<string, Concept & { lines: string[] }>();
  const byId = new Map(catalog.issues.map((i) => [i.id, i]));
  for (const line of ordered(lines)) {
    const issue = line.topicId && byId.get(line.topicId);
    if (!issue) continue;
    const concepts = issue.groups.length ? issue.groups : [{ id: issue.id, name: issue.label, axis: 'topic' }];
    for (const concept of concepts) {
      const group = groups.get(concept.id) ?? { ...concept, lines: [] };
      group.lines.push(line.key);
      groups.set(concept.id, group);
    }
  }
  return [...groups.values()].sort((a, b) => cmp(a.id, b.id));
}

/** Guard the whole transformation, including review references. A duplicate ID in another source kind cannot cover a loss. */
export function verifyCoverage(before: AggregateLine[], after: AggregateLine[], review: ReviewRef[]) {
  const references = (node: Pick<Evidence, 'kind' | 'id'>, origins: string[], memberIds: string[] = []) => [
    ...origins.map((o) => JSON.stringify(['line', o, node.kind, node.id])),
    ...memberIds.map((id) => JSON.stringify(['member', id, node.kind, node.id])),
  ];
  const edges = (lines: AggregateLine[]) =>
    lines.flatMap((l) => l.members.flatMap((m) => references(m.node, m.origins, m.memberIds)));
  const expected = unique(edges(before));
  const actual = unique([...edges(after), ...review.flatMap((r) => references(r, r.origins, r.memberIds))]);
  if (JSON.stringify(expected) !== JSON.stringify(actual))
    throw Error('Aggregation changed source evidence coverage');
  const keyed = new Map(after.map((l) => [l.key, l]));
  if (keyed.size !== after.length) throw Error('Duplicate aggregate identity');
  for (const l of before.filter((l) => l.fixed)) {
    const next = keyed.get(l.key);
    if (!next || JSON.stringify(combine(l, [])) !== JSON.stringify(combine(next, [])))
      throw Error('Protected storyline changed');
  }
}

export function projectAggregation(raw: AggregateLine[], catalog: Catalog, pending: ReviewRef[]) {
  const before = byIdentity(raw).map((l) => ({
    ...l,
    fixed: l.fixed || l.members.some((m) => m.node.pinned === true),
  }));
  const split = splitGenericLines(before, catalog);
  const large = splitLargeLines(split.lines);
  const lines = mergeContained(collectFragments(mergeCrossSubject(large)));
  const review = [...pending, ...split.review].sort(
    (a, b) => cmp(sourceKey(a), sourceKey(b)) || cmp(JSON.stringify(a.origins), JSON.stringify(b.origins)),
  );
  verifyCoverage(before, lines, review);
  return { lines, groups: groupConcepts(lines, catalog), review };
}
