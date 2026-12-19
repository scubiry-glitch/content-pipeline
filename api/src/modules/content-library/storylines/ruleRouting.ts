import type { Recognition } from '../../../kernel/registry/identity.js';
import { subjectPath, type Binding } from './subjectRouting.js';
import { phraseMatch } from './continuation.js';
import { createHash } from 'node:crypto';
import type { MemberSourceKind, TopicLineageInput } from './engine.js';
import type { SignalType } from './signals.js';

interface CandidateBase {
  meetingId?: string;
  ingestedAt?: string;
  signalTurn?: number;
  project?: string;
  projectName?: string;
  projectConflict?: boolean;
  decision?: string;
  predecessors?: { id: string; rel: 'based_on' | 'reaffirms' | 'same_as' }[];
  agenda?: string;
  agendaId?: string;
  id: string;
  subjects: string[];
  identity?: Recognition;
  routeHints?: string[];
  title: string;
  goal?: string;
  summary?: string;
  at: string | null;
  facets?: string[];
  signalTier?: string;
  score5?: number;
  pinned?: boolean;
}
/** Meeting signals carry their subtype and the meeting groups resolved at load time (live, never stored). */
export type RoutingCandidate = CandidateBase &
  (
    | { kind: Exclude<MemberSourceKind, 'meeting' | 'meeting_signal'> }
    | { kind: 'meeting_signal'; signalType: SignalType; scopeIds: string[] }
  );

export interface ConfirmedRoute {
  continuous?: boolean;
  aliases?: string[];
  id: string;
  subjectId: string;
  topicId: string;
  label: string;
  priority: number;
  goal?: string;
  dimension?: string;
  /** 看板二级目录（如「消费贷」「O1 房+人」）：故事线索引按它分组；不参与路由与指纹 */
  conceptGroup?: string;
  subjectsAny: string[];
  bindings?: Binding[];
  subjectName?: string;
  matchAny: string[];
  excludeAny?: string[];
  backbone?: boolean;
  backboneMatchAny?: string[];
  reserved?: boolean;
  signal: 'high' | 'mid' | 'low';
}

export interface RoutedLine {
  route: ConfirmedRoute;
  nodes: RoutingCandidate[];
}

export interface SubjectRoutes {
  subjectId: string;
  hash: string;
  lines: RoutedLine[];
}

const cmp = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const sorted = (values: string[] = []) => [...new Set(values)].sort(cmp);

function routeRecord(route: ConfirmedRoute) {
  return [route.id, route.subjectId, route.topicId, route.label, route.priority, sorted(route.subjectsAny),
    sorted(route.matchAny), sorted(route.excludeAny), !!route.backbone, sorted(route.backboneMatchAny), route.signal,
    ...(route.bindings ? ['identity-v2', sorted(route.bindings.map(b => JSON.stringify(b)))] : []),
    ...(route.continuous ? ['continuous-v1', sorted(route.aliases)] : [])];
}

function nodeRecord(node: RoutingCandidate) {
  // A signal's subtype belongs to its identity for the rebuild fingerprint; existing records keep their shape.
  return [node.kind, node.id, sorted(node.subjects), node.title, node.goal ?? '', node.summary ?? '', node.at,
    ...(node.identity ? [node.identity.refs.map(r => [r.origin,r.id]), sorted(node.routeHints)] : []),
    ...(node.kind === 'meeting_signal' ? [node.signalType] : [])];
}

/** Imported route patterns are regular expressions. A malformed expression is a literal in 115. */
export function patternTest(patterns: string[] = []) {
  const checks = patterns.filter(Boolean).map(pattern => {
    try {
      const regex = new RegExp(pattern, 'i');
      return (text: string) => regex.test(text);
    } catch {
      return (text: string) => text.includes(pattern);
    }
  });
  return (text: string) => checks.some(match => match(text));
}

/** Check input and competing routes before running any text matcher for a subject. */
export type MatchObserver = (node: RoutingCandidate, matched: ConfirmedRoute[], chosen: ConfirmedRoute[]) => void;
export function planSubjectRoutes(
  routes: ConfirmedRoute[], candidates: RoutingCandidate[], previous: ReadonlyMap<string, string> = new Map(), observe?: MatchObserver,
): { changed: SubjectRoutes[]; skipped: string[] } {
  const active = routes.filter(r => !r.reserved).sort((a, b) => b.priority - a.priority || cmp(a.id, b.id));
  const unique = new Map<string, RoutingCandidate>();
  for (const candidate of candidates) {
    if (candidate.projectConflict) continue;
    const key = JSON.stringify([candidate.kind, candidate.id]);
    const existing = unique.get(key);
    if (existing && JSON.stringify(nodeRecord(existing)) !== JSON.stringify(nodeRecord(candidate))) {
      throw new Error('Conflicting versions of the same routing candidate: ' + key);
    }
    unique.set(key, { ...candidate, subjects: sorted(candidate.subjects) });
  }
  const nodes = [...unique.values()].sort((a, b) => cmp(a.kind, b.kind) || cmp(a.id, b.id));
  const inputs = nodes.map(node => {
    const eligible = active.filter(r => r.bindings ? subjectPath(r,node) : r.subjectsAny.some(s => node.subjects.includes(s)));
    return { node, routes: eligible, owners: new Set(eligible.map(r => r.subjectId)) };
  });

  const checks = new Map<ConfirmedRoute, (text: string) => boolean>();
  function matches(rule: ConfirmedRoute, text: string) {
    let test = checks.get(rule);
    if (!test) {
      const include = patternTest(rule.backbone ? rule.backboneMatchAny : rule.matchAny);
      const exclude = patternTest(rule.excludeAny);
      test = value => !exclude(value) && (include(value) ||
        (!!rule.continuous && !rule.backbone && phraseMatch(value,[rule.label,...(rule.aliases ?? [])])));
      checks.set(rule, test);
    }
    return test(text);
  }
  const assignments = new Map<RoutingCandidate, ConfirmedRoute[]>();
  function select(input: typeof inputs[number]) {
    let chosen = assignments.get(input.node);
    if (!chosen) {
      const text = [input.node.title, input.node.goal, input.node.summary].join('\n');
      const matched = input.routes.filter(route => matches(route, text));
      const primary = matched.find(route => !route.backbone);
      const primaryBySubject = new Map<string, ConfirmedRoute>();
      for (const route of matched) {
        if (!route.backbone && !primaryBySubject.has(route.subjectId)) primaryBySubject.set(route.subjectId,route);
      }
      chosen = matched.filter(route => route.backbone || route.signal !== 'high' ||
        route === (route.continuous ? primaryBySubject.get(route.subjectId) : primary));
      observe?.(input.node, matched, chosen);
      assignments.set(input.node, chosen);
    }
    return chosen;
  }

  const changed: SubjectRoutes[] = [];
  const skipped: string[] = [];
  for (const subjectId of sorted([...active.map(r => r.subjectId), ...previous.keys()])) {
    const relevant = inputs.filter(input => input.owners.has(subjectId));
    // A promoted rule on another subject can displace this subject's primary on the same node.
    const dependencies = new Set([...active.filter(r => r.subjectId === subjectId), ...relevant.flatMap(input => input.routes)]);
    const hash = createHash('sha256').update(JSON.stringify([
      'story-route-v1', active.filter(r => dependencies.has(r)).map(routeRecord), relevant.map(input => nodeRecord(input.node)),
    ])).digest('hex');
    if (previous.get(subjectId) === hash) {
      skipped.push(subjectId);
      continue;
    }
    const buckets = new Map<ConfirmedRoute, RoutingCandidate[]>();
    for (const input of relevant) {
      for (const route of select(input)) {
        if (route.subjectId !== subjectId) continue;
        const list = buckets.get(route) ?? [];
        list.push(input.node);
        buckets.set(route, list);
      }
    }
    const lines = active.filter(route => buckets.has(route)).map(route => ({ route, nodes: buckets.get(route)! }));
    changed.push({ subjectId, hash, lines });
  }
  return { changed, skipped };
}

export const routeKey = (id: string) => 'route:' + createHash('sha256').update(id).digest('hex');

export function routeEvidence(route: ConfirmedRoute, node: RoutingCandidate) {
  const path = subjectPath(route,node);
  if (!path) return {};
  const text = [node.title,node.goal,node.summary].join('\n');
  const match = route.backbone ? 'backbone' : patternTest(route.matchAny)(text) ? 'pattern' : 'topic';
  return { routing: {version:2, ...path, match} };
}

/** The existing story writer owns merge order, manual names and pinned members. Store references only. */
export function routeLineInput({ route, nodes }: RoutedLine): TopicLineageInput {
  const extraMembers = nodes.map(node => ({
    sourceKind: node.kind, sourceId: node.id, role: node.kind === 'meeting_question' ? 'question' : 'evidence',
    at: node.at && Number.isFinite(Date.parse(node.at)) ? new Date(node.at).toISOString() : null,
    event: { routeId: route.id, ...routeEvidence(route,node), signal: route.signal, sourceKind: node.kind, sourceId: node.id,
      // 信号成员在事件里留标题快照：因果证据视图只读成员表，不经候选。
      ...(node.kind === 'meeting_signal' ? { signalType: node.signalType, title: node.title } : {}) },
    pinned: false, decisionId: null,
  }));
  const dates = extraMembers.flatMap(member => member.at ? [member.at] : []).sort();
  return {
    identityKey: routeKey(route.id),
    confirmedTopicId: route.topicId, topic: [...route.label].slice(0, 200).join(''), birthMeetingId: null, healthState: 'alive', mentionCount: nodes.length,
    lastActiveAt: dates.at(-1) ?? null, chain: [], extraMembers,
  };
}
