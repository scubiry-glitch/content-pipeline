import { sourceKey } from './aggregation.js';
import type { RoutingCandidate } from './ruleRouting.js';

type Tier = 'high' | 'mid' | 'low';
const weights = { high: 3, mid: 2, low: 1 };
const defaultScores = { high: 4.5, mid: 2.7, low: 1 };
const tierOf = (node: RoutingCandidate): Tier =>
  node.signalTier === 'high' || node.signalTier === 'low' ? node.signalTier : 'mid';
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const unique = (values: string[]) => [...new Set(values)].sort();

export function gateSignals(nodes: RoutingCandidate[], enabled: boolean) {
  const kept: RoutingCandidate[] = [],
    excluded: { kind: RoutingCandidate['kind']; id: string }[] = [];
  for (const node of nodes) {
    if (enabled && node.kind === 'discussion' && node.signalTier === 'low' && !node.pinned) {
      excluded.push({ kind: node.kind, id: node.id });
    } else kept.push(node);
  }
  return { kept, excluded };
}

export function lineSignal(members: RoutingCandidate[]) {
  const nodes = [...new Map(members.map((n) => [sourceKey(n), n])).values()].sort((a, b) =>
    cmp(sourceKey(a), sourceKey(b)),
  );
  const count = nodes.length;
  let score = 0,
    weight = 0,
    high = 0;
  for (const node of nodes) {
    const tier = tierOf(node);
    high += Number(tier === 'high');
    weight += weights[tier];
    const s = node.score5;
    score += typeof s === 'number' && Number.isFinite(s) && s >= 0 && s <= 5 ? s : defaultScores[tier];
  }
  const tier: Tier =
    count && (high / count >= 1 / 3 || weight / count >= 2.5)
      ? 'high'
      : count && weight / count >= 1.5
        ? 'mid'
        : 'low';
  return { count, high, score5: count ? Math.round((100 * score) / count) / 100 : 0, tier };
}
type LineSignal = ReturnType<typeof lineSignal>;

export function contentFitness(title: string, signal: LineSignal) {
  const reasons: string[] = [];
  if (!title.trim() || /综合|其他|整体推进|高层对齐/u.test(title)) reasons.push('议题宽泛');
  if (!(signal.count >= 10 || signal.high >= 3 || (signal.high >= 2 && signal.score5 >= 4)))
    reasons.push('证据厚度不足');
  if (signal.score5 < 4 && signal.high < 2) reasons.push('信号不足');
  return { qualified: reasons.length === 0, reasons };
}

export interface DiagnosticLine {
  key: string;
  label: string;
  topicId: string | null;
  subjects: string[];
  groupIds: string[];
  facet?: string;
  archived: boolean;
  members: RoutingCandidate[];
  routeId?: string;
}
export interface DiagnosticRoute {
  id: string;
  topicId: string;
  label: string;
  subjectId: string;
  groupIds: string[];
  goal: string;
  krIds: string[];
}
function terms(text: string) {
  const parts =
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{Script=Han}]+|[\p{L}\d]+/gu) ?? [];
  const values = new Set<string>();
  for (const part of parts) {
    if (part.length < 2) continue;
    values.add(part);
    if (/\p{Script=Han}/u.test(part)) for (let i = 1; i < part.length; i++) values.add(part.slice(i - 1, i + 1));
  }
  return values;
}
function overlap<T>(a: Set<T>, b: Set<T>) {
  const min = Math.min(a.size, b.size);
  return min ? [...a].filter((k) => b.has(k)).length / min : 0;
}
function okrMatches(line: DiagnosticLine, routes: DiagnosticRoute[]) {
  if (line.routeId || line.archived) return [];
  const text = terms(line.label);
  const matches = routes
    .filter((r) => r.krIds.length)
    .map((r) => {
      const subject = line.subjects.includes(r.subjectId);
      const group = r.groupIds.some((g) => line.groupIds.includes(g));
      const topic = r.topicId === line.topicId;
      const similarity = overlap(text, terms(r.label + ' ' + r.goal));
      const score = Number(subject) * 5 + Number(group) * 5 + Number(topic) * 4 + Math.round(4 * similarity);
      return { routeId: r.id, score, krIds: unique(r.krIds) };
    })
    .filter((r) => r.score >= 6)
    .sort((a, b) => b.score - a.score || cmp(a.routeId, b.routeId));
  return matches.filter((r) => r.score >= matches[0].score - 2).slice(0, 3);
}
function splitPeers(lines: DiagnosticLine[]) {
  const groups = new Map<string, DiagnosticLine[]>(),
    peers = new Map<string, string[]>();
  for (const line of lines) {
    if (line.archived || (!line.routeId && !line.topicId)) continue;
    const owners = unique(line.subjects);
    const base = line.label
      .normalize('NFKC')
      .replace(/(?:\s*·\s*(?:\d+|其他))+$/u, '')
      .trim();
    const keys = line.routeId
      ? [['route', line.routeId]]
      : [
          ['topic', owners, line.topicId],
          ['label', owners, base],
        ];
    for (const identity of keys) {
      const key = JSON.stringify(identity);
      const group = groups.get(key) ?? [];
      group.push(line);
      groups.set(key, group);
    }
  }
  for (const group of groups.values()) {
    const records = group.map((line) => ({
      line,
      words: terms(line.label),
      sources: new Set(line.members.map(sourceKey)),
    }));
    for (let i = 0; i < records.length; i++)
      for (const b of records.slice(i + 1)) {
        const a = records[i];
        // A2.3 deliberately gives distinct facets their own views, even if the parent topic is the same.
        if (a.line.facet !== b.line.facet) continue;
        if (!a.line.routeId && a.line.topicId !== b.line.topicId && a.line.label === b.line.label) continue;
        if (
          !a.line.routeId &&
          a.line.label !== b.line.label &&
          overlap(a.words, b.words) < 0.55 &&
          overlap(a.sources, b.sources) < 0.25
        )
          continue;
        for (const [key, peer] of [
          [a.line.key, b.line.key],
          [b.line.key, a.line.key],
        ]) {
          const list = peers.get(key) ?? [];
          list.push(peer);
          peers.set(key, list);
        }
      }
  }
  return peers;
}
export function diagnoseGrowth(lines: DiagnosticLine[], routes: DiagnosticRoute[], now: Date) {
  const counts = {
    new: 0,
    active: 0,
    stable: 0,
    dirty: 0,
    split_review: 0,
    anchor_candidate: 0,
    archived: 0,
    okr_candidate: 0,
  };
  const peers = splitPeers(lines);
  const byRoute = new Map(routes.map((r) => [r.id, r]));
  const diagnoses = [...lines]
    .sort((a, b) => cmp(a.key, b.key))
    .map((line) => {
      const signal = lineSignal(line.members);
      const content = contentFitness(line.label, signal);
      const matches = okrMatches(line, routes);
      const route = line.routeId && byRoute.get(line.routeId);
      const recent = line.members.some((n) => {
        const days = (now.getTime() - Date.parse(n.at ?? '')) / 86400000;
        return days >= -1 && days <= 14;
      });
      const similar = unique(peers.get(line.key) ?? []);
      const reasons: string[] = [];
      if (line.routeId && !route) reasons.push('原路由已退出');
      if (!line.subjects.length) reasons.push('缺少主体');
      if (!line.topicId) reasons.push('缺少确认议题');
      if (signal.count >= 3 && /^(综合|其他|未分类|未归类|默认|整体推进|总览)$/u.test(line.label.trim()))
        reasons.push('议题过于宽泛');
      if (route && (!line.subjects.includes(route.subjectId) || line.topicId !== route.topicId))
        reasons.push('与确认路由归属不一致');
      const flags: (keyof typeof counts)[] = [];
      if (line.archived) flags.push('archived');
      else {
        if (reasons.length) flags.push('dirty');
        if (similar.length) flags.push('split_review');
        if (!line.routeId && signal.tier === 'high') flags.push('anchor_candidate');
        if (!line.routeId && signal.count <= 2) flags.push('new');
        if (!flags.length) flags.push(recent ? 'active' : 'stable');
        if (matches.length && (signal.tier === 'high' || signal.count >= 5)) flags.push('okr_candidate');
      }
      for (const flag of flags) counts[flag]++;
      const score = Math.min(
        100,
        (signal.high || signal.tier === 'high' ? 35 : signal.tier === 'mid' ? 20 : 8) +
          Math.min(30, signal.count * 2) +
          Number(recent) * 20 +
          Number(matches.length > 0) * 10 +
          Number(!!route) * 5,
      );
      return {
        key: line.key,
        label: line.label,
        status: flags[0],
        flags,
        score,
        signal,
        content,
        recent,
        dirtyReasons: reasons,
        splitPeers: similar,
        okrMatches: matches,
      };
    });
  const monitored = diagnoses.filter((d) => !d.key.startsWith('CAP-'));
  const total = monitored.length,
    singletons = monitored.filter((d) => d.signal.count === 1).length;
  return {
    counts,
    lines: diagnoses,
    qc: {
      total,
      singletons,
      singletonRatio: total ? singletons / total : null,
      qualified: monitored.filter((d) => d.content.qualified).length,
    },
  };
}
