import { continuityIndex, reportWindow, type Background, type Link } from './continuity.js';
import { assembleEvidence } from '../review/actionEvidence.js';
import { reportEvidence } from '../runs/staged/reportEvidence.js';
import type { Stage0Turn } from '../runs/staged/stage0.js';

type Action = {
  id: string;
  source?: string;
  text: string;
  known: number;
  owner?: string;
  anchors: number[];
  refs: unknown;
  decisionEntities?: string[];
  decisionId?: string;
  decision?: string;
  line?: string;
  entities?: string[];
};
type Event = {
  refs?: unknown;
  human?: boolean;
  id: string;
  known: number;
  rel: string;
  status: string;
  turn: number;
  quote: string;
};
export type Frame = {
  ws: string;
  id: string;
  group: string;
  at: number;
  known: number;
  turns: Stage0Turn[];
  projects: string[];
  people: string[];
  entities?: string[];
  actions: Action[];
  events: Event[];
  links?: Link[];
};
export type Prior = { relocated?: boolean; meetingId: string; at: number; turn: number; quote: string };
export type Candidate = {
  source?: string;
  updated_at?: string;
  id: string;
  sourceId: string;
  at: number;
  action: string;
  via: 'action' | 'origin' | 'report' | 'decision' | 'storyline' | 'context';
  origin: { turn: number; text: string; kind: 'reply' | 'source' }[];
  history: Prior[];
  context?: Background[];
  omittedReports?: number;
  decisionReplaced?: boolean;
  matchTurns?: number[];
  current: { turn: number; text: string }[];
  decision?: string;
  ownerPresent: boolean;
  sharedProject: boolean;
  projectGap: boolean;
  sharedEntity: boolean;
  ambiguous: boolean;
};
const compatible = (a: Frame, b: Frame) =>
  a.projects.length <= 1 &&
  b.projects.length <= 1 &&
  (!a.projects.length || !b.projects.length || a.projects[0] === b.projects[0]);
const order = (a: Frame, b: Frame) => a.at - b.at || a.id.localeCompare(b.id);
const clean = (s: string) => s.trim().slice(0, 200);
const DAY = 86400000;

// Prediction has no dependency on the outcome of this meeting, today's ledger status, or a future meeting.
export function projectMemory(
  now: Frame,
  prior: Frame[],
  limit = 8,
  mode: 'memory' | 'actionOnly' | 'continuous' = 'memory',
) {
  const frames = [
    ...new Map(
      prior
        .filter(
          (m) =>
            m.ws === now.ws &&
            m.id !== now.id &&
            m.group !== now.group &&
            m.at < now.at &&
            m.at >= now.at - 180 * DAY &&
            m.known <= now.known &&
            compatible(now, m),
        )
        .sort(order)
        .map((m) => [m.group, m]),
    ).values(),
  ];
  const history = new Map<string, { frame: Frame; event: Event }[]>();
  const byLine = new Map<string, { frame: Frame; action: Action }[]>();
  for (const frame of frames) {
    for (const event of frame.events) {
      if (event.known > now.known || event.status !== 'active') continue;
      const list = history.get(event.id) ?? [];
      list.push({ frame, event });
      history.set(event.id, list);
    }
    for (const action of frame.actions) {
      if (!action.line || action.known > now.known) continue;
      const list = byLine.get(action.line) ?? [];
      list.push({ frame, action });
      byLine.set(action.line, list);
    }
  }
  // Replacing a duplicate keeps its first insertion position in Map.
  if (mode === 'continuous') frames.sort(order);
  const continuity = mode === 'continuous' ? continuityIndex(frames, now.known) : undefined;
  const entities = new Set(now.entities);
  if (continuity)
    for (const a of now.actions)
      if (a.known <= now.known) for (const id of a.decisionEntities ?? []) entities.add(id);
  const entries = new Map<string, Omit<Candidate, 'current' | 'via' | 'ambiguous'>>();
  const keys: { id: string; text: string; target: string; via: Candidate['via']; report?: Prior }[] = [];
  for (const frame of frames)
    for (const action of frame.actions) {
      if (action.known > now.known) continue;
      const events = (history.get(action.id) ?? []).filter(
        (e) => e.frame.at > frame.at && compatible(frame, e.frame),
      );
      if (events.some((e) => ['completes', 'cancels'].includes(e.event.rel))) continue;
      const evidence = assembleEvidence(frame.turns, action.anchors, action.refs);
      if (!evidence.focus || evidence.issue) continue;
      const chain = continuity?.(action.id);

      const reports =
        chain?.direct ??
        events
          .flatMap(({ frame: m, event: e }) =>
            e.rel === 'progresses' &&
            typeof e.quote === 'string' &&
            e.quote.trim().length >= 4 &&
            m.turns[e.turn - 1]?.text.includes(e.quote)
              ? [{ meetingId: m.id, at: m.at, turn: e.turn, quote: clean(e.quote) }]
              : [],
          )
          .slice(-3);
      const entry = {
        source: action.source,
        updated_at: new Date(action.known).toISOString(),
        id: action.id,
        sourceId: frame.id,
        at: frame.at,
        action: clean(action.text),
        history: reports,
        ...(chain
          ? {
              context: chain.context,
              decisionReplaced: chain.superseded,
              omittedReports: Math.max(0, reports.length - 3),
            }
          : {}),
        origin: evidence.lines.map(({ turn, text, kind }) => ({ turn, text, kind })),
        decision: action.decision && clean(action.decision),
        ownerPresent: !!action.owner && now.people.includes(action.owner),
        projectGap: frame.projects.length !== now.projects.length,
        sharedProject: !!frame.projects.length && frame.projects[0] === now.projects[0],
        sharedEntity: [
          ...(action.entities ?? []),
          ...(continuity ? (action.decisionEntities ?? []) : []),
        ].some((id) => entities.has(id)),
      };
      entries.set(action.id, entry);
      const add = (via: Candidate['via'], text: string, report?: Prior) =>
        keys.push({ id: String(keys.length), text, via, report, target: action.id });
      add('action', entry.action);
      if (mode === 'actionOnly') continue;
      add('origin', evidence.focus.quote);
      for (const r of reports) add('report', r.quote, r);
      for (const c of chain?.context ?? []) add(c.kind === 'storyline' ? 'storyline' : 'context', c.quote);
      if (entry.decision) add('decision', entry.decision);
      // A sibling is a retrieval hint only. Never use its words as delivery evidence.
      if (!continuity && action.line)
        for (const other of (byLine.get(action.line) ?? [])
          .filter((o) => o.frame.at > frame.at && compatible(frame, o.frame))
          .slice(-2))
          add('storyline', other.action.text);
    }
  const matches = reportEvidence(now.turns, keys);
  const best = new Map<string, { score: number; item: Candidate }>();
  for (const key of keys) {
    const match = matches.get(key.id);
    if (!match) continue;
    const entry = entries.get(key.target)!;
    const score =
      match.strength +
      (entry.ownerPresent ? 0.16 : 0) +
      (entry.sharedProject ? 0.07 : 0) +
      (entry.sharedEntity ? 0.06 : 0);
    // Apply a common retrieval floor to both arms, independent of the display budget.
    // Shared context can rescue sparse wording, but cannot generate a candidate.
    if (score < 1 / 3) continue;
    if ((best.get(entry.id)?.score ?? 0) >= score) continue;
    const windows = new Map<number, string>();
    for (const { n, offset } of match.windows.slice(0, 2)) {
      const turn = now.turns[n - 1];
      windows.set(n, turn.text.slice(Math.max(0, offset - 48), offset + 168));
      if (now.turns[n] && !windows.has(n + 1)) windows.set(n + 1, now.turns[n].text.slice(0, 90));
    }
    const current = [...windows].sort(([a], [b]) => a - b).map(([turn, text]) => ({ turn, text }));
    best.set(entry.id, {
      score,
      item: {
        ...entry,
        history: reportWindow(entry.history, key.report),
        current,
        matchTurns: match.windows.slice(0, 2).map((w) => w.n),
        via: key.via,
        ambiguous:
          entry.projectGap || key.via === 'storyline' || key.via === 'context' || !!entry.decisionReplaced,
      },
    });
  }
  const ranked = [...best.values()].sort(
    (a, b) => b.score - a.score || b.item.at - a.item.at || a.item.id.localeCompare(b.item.id),
  );
  // Check competitors before truncation. Identical excerpts within a single task are not rivals.
  const witnesses = new Map<string, number>();
  for (const { item } of ranked)
    for (const line of item.current) {
      if (item.current.some((x) => x.turn === line.turn - 1)) continue;
      witnesses.set(line.text, (witnesses.get(line.text) ?? 0) + 1);
    }
  // Project diversity and task competition have different budgets. Do not let a long
  // series of near-identical tasks from one project crowd all other projects out.
  const projects: { id: string; sourceId: string; turn: number }[] = [];
  if (continuity) {
    const scopes = new Map(frames.map((f) => [f.id, f.projects[0]]));
    for (const { item } of ranked) {
      const id = scopes.get(item.sourceId),
        source = item.origin.find((l) => l.kind === 'source');
      if (!id || !source || projects.some((x) => x.id === id)) continue;
      projects.push({ id, sourceId: item.sourceId, turn: source.turn });
      if (projects.length === 3) break;
    }
  }
  const selected = ranked.slice(0, limit);
  // Preserve the lead and at most one slot for a matching, directly quoted progress report.
  if (continuity && limit > 1 && ranked.length > limit && !selected.some((x) => x.item.history.length)) {
    const relay = ranked.find((x) => x.item.via === 'report');
    if (relay) selected[limit - 1] = relay;
  }
  const items = selected.map(({ item }) => ({
    ...item,
    ambiguous: item.ambiguous || item.current.some((l) => (witnesses.get(l.text) ?? 0) > 1),
  }));
  return {
    meetingId: now.id,
    items,
    more: ranked.length > items.length,
    ...(continuity ? { projects } : {}),
  };
}

export function replayMemory(frames: Frame[], workspace: string) {
  const prior: Frame[] = [];
  return frames
    .filter((f) => f.ws === workspace)
    .sort(order)
    .map((now) => {
      const result = projectMemory(now, prior);
      prior.push(now);
      return result;
    });
}
