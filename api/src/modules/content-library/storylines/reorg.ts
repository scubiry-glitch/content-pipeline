// ADR-006 阶段 2a：故事线重整——成员快照与差异（纯函数，不碰数据库）。
// 故事线是读时投影；重整只「记录」前后两次投影的成员差异，从不改线、不改人工决定。
import type { MemberDecision } from './editorial.js';
import type { RoutingCandidate } from './ruleRouting.js';

type Kind = RoutingCandidate['kind'];

/** 快照里的一行：某成员此刻在某条线上，以及它为什么在 */
export interface MembershipRow {
  lineKey: string;
  lineLabel: string;
  kind: Kind;
  id: string;
  reason: string;
}

export interface ProjectionLineLike {
  key: string;
  label: string;
  members: { kind: Kind; id: string; origins: string[]; memberIds: string[] }[];
}

export type ReorgEventType = 'line_added' | 'line_removed' | 'member_joined' | 'member_left' | 'member_moved';

export interface ReorgEvent {
  event: ReorgEventType;
  lineKey: string;
  lineLabel: string;
  kind: Kind | null;
  id: string | null;
  /** 线事件：相关的另一条线（拆分来源等）；移动事件：原来所在的线 */
  fromLineKey: string | null;
  fromLineLabel: string | null;
  reason: string;
}

/** 成员加入原因：规则路由 / 自动聚合 / 人工纳入 / 已确认的问题主题 */
export function memberReason(m: { origins: string[]; memberIds: string[] }, manuallyIncluded = false): string {
  if (manuallyIncluded) return 'manual_include';
  if (m.origins.some((o) => o.startsWith('question-topic:'))) return 'question_topic';
  if (!m.origins.length && !m.memberIds.length) return 'manual_include';
  if (m.origins.some((o) => o.startsWith('route:'))) return 'rule';
  return 'aggregation';
}

const memberKey = (r: { kind: string; id: string }) => `${r.kind}:${r.id}`;
const decisionKey = (lineKey: string, kind: string, id: string) => `${lineKey}\u0000${kind}\u0000${id}`;
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function snapshotFromProjection(lines: ProjectionLineLike[], decisions: MemberDecision[]): MembershipRow[] {
  const included = new Set(decisions.filter((d) => d.included).map((d) => decisionKey(d.key, d.kind, d.id)));
  const rows = new Map<string, MembershipRow>();
  for (const line of lines)
    for (const m of line.members) {
      const k = decisionKey(line.key, m.kind, m.id);
      if (rows.has(k)) continue;
      rows.set(k, {
        lineKey: line.key,
        lineLabel: line.label,
        kind: m.kind,
        id: m.id,
        reason: memberReason(m, included.has(k)),
      });
    }
  return [...rows.values()].sort(
    (a, b) => byText(a.lineKey, b.lineKey) || byText(a.kind, b.kind) || byText(a.id, b.id),
  );
}

interface LineRef {
  key: string;
  label: string;
}
interface LineChange {
  reason: 'new' | 'gone' | 'split' | 'regrouped' | 'rekeyed';
  family: number;
  related: LineRef | null;
}
const RESTRUCTURE = new Set(['split', 'regrouped', 'rekeyed']);
const SEP = ' · ';

/**
 * 拆分的子线标签是「父标签 · 维度」，残余子线沿用父标签（aggregation.ts splitLargeLines）。
 * 按标签前缀把新增/消失的线归成「家族」，据此区分拆分、收拢、换 key 与真正的新线/消失。
 */
function relateLines(added: LineRef[], removed: LineRef[]): Map<string, LineChange> {
  const tagged = [
    ...added.map((l) => ({ ...l, side: 'added' as const })),
    ...removed.map((l) => ({ ...l, side: 'removed' as const })),
  ].sort((a, b) => a.label.length - b.label.length || byText(a.label, b.label) || byText(a.key, b.key));
  const families: { root: string; lines: typeof tagged }[] = [];
  for (const line of tagged) {
    const family = families.find((f) => line.label === f.root || line.label.startsWith(f.root + SEP));
    if (family) family.lines.push(line);
    else families.push({ root: line.label, lines: [line] });
  }
  const changes = new Map<string, LineChange>();
  families.forEach((f, family) => {
    const adds = f.lines.filter((l) => l.side === 'added').sort((a, b) => byText(a.key, b.key));
    const rems = f.lines.filter((l) => l.side === 'removed').sort((a, b) => byText(a.key, b.key));
    const isRoot = (l: LineRef) => l.label === f.root;
    let reason: LineChange['reason'];
    if (!rems.length) reason = 'new';
    else if (!adds.length) reason = 'gone';
    else if (rems.some(isRoot) && adds.some((l) => !isRoot(l))) reason = 'split';
    else if (adds.some(isRoot) && rems.some((l) => !isRoot(l))) reason = 'regrouped';
    else reason = 'rekeyed';
    const origin = rems.find(isRoot) ?? rems[0] ?? null;
    const target = adds.find(isRoot) ?? adds[0] ?? null;
    for (const l of adds) changes.set(l.key, { reason, family, related: origin && { key: origin.key, label: origin.label } });
    for (const l of rems) changes.set(l.key, { reason, family, related: target && { key: target.key, label: target.label } });
  });
  return changes;
}

function lineIndex(rows: MembershipRow[]) {
  const lines = new Map<string, string>();
  for (const r of rows) if (!lines.has(r.lineKey)) lines.set(r.lineKey, r.lineLabel);
  return lines;
}

function membersIndex(rows: MembershipRow[]) {
  const members = new Map<string, Map<string, MembershipRow>>();
  for (const r of rows) {
    const k = memberKey(r);
    const at = members.get(k) ?? new Map<string, MembershipRow>();
    at.set(r.lineKey, r);
    members.set(k, at);
  }
  return members;
}

/** 前后两次快照的差异：线的增减（含拆分/收拢）与成员的进、出、移动 */
export function diffMembership(prev: MembershipRow[], next: MembershipRow[], decisions: MemberDecision[]): ReorgEvent[] {
  const prevLines = lineIndex(prev);
  const nextLines = lineIndex(next);
  const added = [...nextLines].filter(([k]) => !prevLines.has(k)).map(([key, label]) => ({ key, label }));
  const removed = [...prevLines].filter(([k]) => !nextLines.has(k)).map(([key, label]) => ({ key, label }));
  const changes = relateLines(added, removed);
  const excluded = new Set(decisions.filter((d) => !d.included).map((d) => decisionKey(d.key, d.kind, d.id)));

  const events: ReorgEvent[] = [];
  const lineEvent = (event: 'line_added' | 'line_removed', l: LineRef) => {
    const c = changes.get(l.key)!;
    events.push({
      event, lineKey: l.key, lineLabel: l.label, kind: null, id: null,
      fromLineKey: c.related?.key ?? null, fromLineLabel: c.related?.label ?? null, reason: c.reason,
    });
  };
  for (const l of [...added].sort((a, b) => byText(a.key, b.key))) lineEvent('line_added', l);
  for (const l of [...removed].sort((a, b) => byText(a.key, b.key))) lineEvent('line_removed', l);

  const before = membersIndex(prev);
  const after = membersIndex(next);
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort(byText);
  for (const k of keys) {
    const was = before.get(k) ?? new Map<string, MembershipRow>();
    const now = after.get(k) ?? new Map<string, MembershipRow>();
    const left = [...was.keys()].filter((l) => !now.has(l)).sort(byText);
    const joined = [...now.keys()].filter((l) => !was.has(l)).sort(byText);
    for (const lineKey of joined) {
      const row = now.get(lineKey)!;
      const change = changes.get(lineKey);
      const sameFamily = left.findIndex((l) => change && changes.get(l)?.family === change.family);
      const fromIndex = sameFamily >= 0 ? sameFamily : left.length ? 0 : -1;
      if (fromIndex >= 0) {
        const [fromKey] = left.splice(fromIndex, 1);
        const from = was.get(fromKey)!;
        events.push({
          event: 'member_moved', lineKey, lineLabel: row.lineLabel, kind: row.kind, id: row.id,
          fromLineKey: fromKey, fromLineLabel: from.lineLabel,
          reason: sameFamily >= 0 && RESTRUCTURE.has(change!.reason) ? change!.reason : 'rerouted',
        });
        continue;
      }
      events.push({
        event: 'member_joined', lineKey, lineLabel: row.lineLabel, kind: row.kind, id: row.id,
        fromLineKey: null, fromLineLabel: null,
        reason: change && RESTRUCTURE.has(change.reason) ? change.reason : row.reason,
      });
    }
    for (const lineKey of left) {
      const row = was.get(lineKey)!;
      const change = changes.get(lineKey);
      let reason = 'unmatched';
      if (excluded.has(decisionKey(lineKey, row.kind, row.id))) reason = 'manual_exclude';
      else if (change?.reason === 'gone') reason = 'line_gone';
      else if (change && RESTRUCTURE.has(change.reason)) reason = change.reason;
      events.push({
        event: 'member_left', lineKey, lineLabel: row.lineLabel, kind: row.kind, id: row.id,
        fromLineKey: null, fromLineLabel: null, reason,
      });
    }
  }
  return events;
}

export function summarizeEvents(events: ReorgEvent[]) {
  const count = (t: ReorgEventType) => events.filter((e) => e.event === t).length;
  return {
    linesAdded: count('line_added'),
    linesRemoved: count('line_removed'),
    joined: count('member_joined'),
    left: count('member_left'),
    moved: count('member_moved'),
  };
}
