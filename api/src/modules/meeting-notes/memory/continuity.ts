import { assembleEvidence } from '../review/actionEvidence.js';
import type { Frame, Prior } from './projection.js';

export type Link = {
  kind: 'same_as' | 'based_on' | 'supersedes' | 'reaffirms';
  from: string;
  to: string;
  known: number;
  refs?: unknown;
};
export type Background = Prior & { kind: Link['kind'] | 'storyline' | 'related_report' };
type Node = { frame: Frame; action: Frame['actions'][number] };
export const backgroundLabels = {
  same_as: '同一事项再次提及',
  related_report: '关联事项的汇报',
  storyline: '同线其他事项',
  based_on: '后续决策依据',
  reaffirms: '后续重申',
  supersedes: '后续决策已取代原决定',
} as const;

// Prefer any direct citation to relocation. Never turn an anchor without a quote into a report.
export function locateReport(frame: Frame, refs: unknown): Prior | undefined {
  if (!Array.isArray(refs) || refs.some((r) => r?.source === 'summary_conflict')) return;
  const valid = refs.filter(
    (r) =>
      typeof r?.quote === 'string' && r.quote.trim().length >= 4 && Number.isInteger(r.turn) && r.turn > 0,
  );
  for (const relocate of [false, true])
    for (const r of valid) {
      const quote: string = r.quote.trim();
      let n = r.turn;
      if (relocate) {
        const turns = frame.turns.filter((t) => t.text.includes(quote));
        if (turns.length !== 1 || turns[0].text.indexOf(quote) !== turns[0].text.lastIndexOf(quote)) continue;
        n = turns[0].n;
      }
      if (frame.turns[n - 1]?.text.includes(quote))
        return {
          meetingId: frame.id,
          at: frame.at,
          turn: n,
          quote: quote.slice(0, 200),
          ...(relocate ? { relocated: true } : {}),
        };
    }
}
function remember<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key) ?? [];
  list.push(value);
  map.set(key, list);
}
const byTime = (a: Prior, b: Prior) =>
  a.at - b.at || a.meetingId.localeCompare(b.meetingId) || a.turn - b.turn;
const compatible = (a: Frame, b: Frame) =>
  !a.projects.length || !b.projects.length || a.projects[0] === b.projects[0];

// Input frames have already passed time, workspace, duplicate and project filters.
// One explicit hop only. A sibling cannot lend its terminal state to another task.
export function continuityIndex(frames: Frame[], known: number) {
  const nodes = new Map<string, Node>(),
    lines = new Map<string, Node[]>(),
    reports = new Map<string, Prior[]>();
  const background = new Map<string, Background[]>(),
    decisions = new Map<string, Node[]>();
  const terminals = new Set<string>();
  const replaced = new Set<string>();
  const blocked = new Set<string>();
  for (const frame of frames) {
    for (const action of frame.actions) {
      if (action.known > known) continue;
      const node = { frame, action };
      nodes.set(action.id, node);
      if (action.line) remember(lines, action.line, node);
      if (action.decisionId) remember(decisions, action.decisionId, node);
    }
    for (const e of frame.events) {
      if (e.known > known) continue;
      if (e.status === 'rejected' || e.status === 'retracted') blocked.add(frame.id + '/' + e.id);
      if (e.status !== 'active') continue;
      const origin = nodes.get(e.id);
      if (!origin || origin.frame.at >= frame.at || !compatible(frame, origin.frame)) continue;
      if (e.rel === 'completes' || e.rel === 'cancels') terminals.add(e.id);
      if (e.rel !== 'progresses') continue;
      const report = locateReport(frame, e.refs ?? [e]);
      if (report) remember(reports, e.id, report);
    }
  }
  const cited = new Map<string, Prior | undefined>();
  function source(node: Node) {
    const { action: a, frame: f } = node;
    if (!cited.has(a.id)) {
      const ev = assembleEvidence(f.turns, a.anchors, a.refs);
      cited.set(
        a.id,
        !ev.issue && ev.focus && ev.focus.quote.length >= 4
          ? { meetingId: f.id, at: f.at, turn: ev.focus.turn, quote: ev.focus.quote }
          : undefined,
      );
    }
    return cited.get(a.id);
  }
  function add(node: Node, other: Frame, kind: Background['kind'], cite?: Prior) {
    if (
      !cite ||
      node.frame.at === other.at ||
      !compatible(node.frame, other) ||
      blocked.has(other.id + '/' + node.action.id)
    )
      return;
    remember(background, node.action.id, { ...cite, kind });
  }
  const byId = new Map(frames.map((f) => [f.id, f]));
  for (const f of frames)
    for (const link of f.links ?? []) {
      if (link.known > known) continue;
      if (link.kind === 'same_as') {
        if (
          f.links?.some(
            (x) => x.kind === 'same_as' && x.from === link.from && x.known <= known && x.to !== link.to,
          )
        )
          continue;
        const old = nodes.get(link.to),
          later = nodes.get(link.from);
        if (
          !old ||
          !later ||
          later.frame !== f ||
          old.frame.at >= f.at ||
          !compatible(old.frame, f) ||
          !source(old) ||
          !source(later)
        )
          continue;
        add(old, f, 'same_as', source(later));
        add(later, old.frame, 'same_as', source(old));
        if (!terminals.has(link.from) && !blocked.has(f.id + '/' + old.action.id)) {
          for (const report of reports.get(link.from) ?? []) {
            const other = byId.get(report.meetingId);
            if (other) add(old, other, 'related_report', report);
          }
        }
      } else {
        for (const node of decisions.get(link.to) ?? []) {
          if (node.frame.at >= f.at || !compatible(node.frame, f)) continue;
          if (link.kind === 'supersedes') replaced.add(node.action.id);
          add(node, f, link.kind, locateReport(f, link.refs));
        }
      }
    }
  // Each line contributes at most one unambiguous source per meeting. Avoid
  // materializing every pair of tasks in a long storyline.
  for (const peers of lines.values()) {
    const unique = new Map<string, Node | null>();
    for (const peer of peers) unique.set(peer.frame.id, unique.has(peer.frame.id) ? null : peer);
    const recent = [...unique.values()].reverse();
    for (const node of peers) {
      const project = node.frame.projects[0];
      if (!project) continue;
      let remaining = 3;
      for (const peer of recent) {
        if (!peer || peer.frame.projects[0] !== project || peer.frame.at === node.frame.at || !source(peer))
          continue;
        add(node, peer.frame, 'storyline', source(peer));
        if (--remaining === 0) break;
      }
    }
  }
  return (id: string) => {
    const direct = [...new Map((reports.get(id) ?? []).sort(byTime).map((x) => [x.meetingId, x])).values()];
    const seen = new Set(direct.map((x) => x.meetingId));
    const ranked = (background.get(id) ?? []).sort(
      (a, b) => priority(a.kind) - priority(b.kind) || byTime(b, a),
    );
    const context = ranked.filter((c) => {
      if (seen.has(c.meetingId) && c.kind !== 'supersedes') return false;
      seen.add(c.meetingId);
      return true;
    });
    return { direct, context: context.slice(0, 3).sort(byTime), superseded: replaced.has(id) };
  };
}
const priority = (k: Background['kind']) =>
  ['supersedes', 'related_report', 'same_as', 'reaffirms', 'based_on', 'storyline'].indexOf(k);

// Keep the matching report alongside the newest events, even if its number has disappeared from later reports.
export function reportWindow(reports: Prior[], matched?: Prior) {
  const recent = reports.slice(-3);
  return matched && !recent.includes(matched) ? [matched, ...recent.slice(-2)] : recent;
}
