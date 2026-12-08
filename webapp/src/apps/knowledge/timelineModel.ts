// webapp/src/apps/knowledge/timelineModel.ts
// A3.5 知识时间轴：泳道 × 真实时间 × 因果箭头 + 因果时间链提取
import type { KnowledgeSourceKind } from './pivotModel';

export interface TimelineLane {
  key: string;
  label: string;
}

export interface TimelineEvent {
  key: string;
  kind: KnowledgeSourceKind;
  id: string;
  title: string;
  at: string | null;
  lineKeys: string[];
}

export interface TimelineEdge {
  from: string;
  to: string;
  lineKey: string;
  relation?: string;
  gapDays?: number;
}

export interface KnowledgeTimelineData {
  lanes: TimelineLane[];
  events: TimelineEvent[];
  undated: TimelineEvent[];
  edges: TimelineEdge[];
}

export interface PositionedTimelineNode extends TimelineEvent {
  ms: number;
  xPct: number;
}

export interface PositionedTimelineArrow {
  fromKey: string;
  toKey: string;
  fromX: number;
  toX: number;
  gapDays?: number;
}

export interface PositionedTimelineLane {
  key: string;
  label: string;
  nodes: PositionedTimelineNode[];
  arrows: PositionedTimelineArrow[];
}

export interface TimelineLayout {
  minMs: number;
  maxMs: number;
  ticks: Array<{ ms: number; label: string; xPct: number }>;
  lanes: PositionedTimelineLane[];
  undatedCount: number;
  totalEvents: number;
  totalArrows: number;
}

export interface TimeChain {
  lineKey: string;
  lineLabel: string;
  steps: TimelineEvent[];
  edgeCount: number;
}

export function buildTimelineLayout(
  data: KnowledgeTimelineData,
  filter: { query: string; source: '' | KnowledgeSourceKind },
): TimelineLayout {
  const kw = filter.query.trim().toLowerCase();
  const filteredEvents = data.events.filter((e) => {
    if (filter.source && e.kind !== filter.source) return false;
    return Number.isFinite(Date.parse(e.at ?? ''));
  });

  const times = filteredEvents.map((e) => Date.parse(e.at!));
  const minMs = times.length ? Math.min(...times) : 0;
  const maxMs = times.length ? Math.max(...times) : 0;
  const span = Math.max(1, maxMs - minMs);
  const toPct = (ms: number) => (maxMs === minMs ? 50 : ((ms - minMs) / span) * 100);

  const ticks: TimelineLayout['ticks'] = [];
  if (times.length) {
    const tickCount = maxMs === minMs ? 1 : 5;
    for (let i = 0; i < tickCount; i++) {
      const ratio = tickCount === 1 ? 0.5 : i / (tickCount - 1);
      const ms = Math.round(minMs + ratio * (maxMs - minMs));
      ticks.push({
        ms,
        label: new Date(ms).toISOString().slice(0, 10),
        xPct: ratio * 100,
      });
    }
  }

  const eventsByLane = new Map<string, PositionedTimelineNode[]>();
  for (const e of filteredEvents) {
    const ms = Date.parse(e.at!);
    const positioned: PositionedTimelineNode = { ...e, ms, xPct: toPct(ms) };
    for (const lk of e.lineKeys) {
      const list = eventsByLane.get(lk) ?? [];
      list.push(positioned);
      eventsByLane.set(lk, list);
    }
  }

  const lanes: PositionedTimelineLane[] = [];
  let totalArrows = 0;

  for (const lane of data.lanes) {
    const nodes = (eventsByLane.get(lane.key) ?? []).sort((a, b) => a.ms - b.ms || a.key.localeCompare(b.key));
    if (!nodes.length) continue;
    if (kw) {
      const hitLane = lane.label.toLowerCase().includes(kw);
      const hitNode = nodes.some((n) => n.title.toLowerCase().includes(kw));
      if (!hitLane && !hitNode) continue;
    }

    const posByKey = new Map(nodes.map((n) => [n.key, n.xPct]));
    const arrows: PositionedTimelineArrow[] = [];
    for (const edge of data.edges) {
      if (edge.lineKey !== lane.key) continue;
      const fromX = posByKey.get(edge.from);
      const toX = posByKey.get(edge.to);
      if (fromX === undefined || toX === undefined) continue;
      arrows.push({ fromKey: edge.from, toKey: edge.to, fromX, toX, gapDays: edge.gapDays });
    }
    totalArrows += arrows.length;
    lanes.push({ key: lane.key, label: lane.label, nodes, arrows });
  }

  return {
    minMs,
    maxMs,
    ticks,
    lanes,
    undatedCount: data.undated.length,
    totalEvents: filteredEvents.length,
    totalArrows,
  };
}

/** 按泳道把连通因果边串联成有序时间链（供「时间链视图」展示） */
export function extractTimeChains(data: KnowledgeTimelineData): TimeChain[] {
  const eventByKey = new Map(data.events.map((e) => [e.key, e]));
  const laneByKey = new Map(data.lanes.map((l) => [l.key, l.label]));
  const edgesByLane = new Map<string, TimelineEdge[]>();
  for (const e of data.edges) {
    const list = edgesByLane.get(e.lineKey) ?? [];
    list.push(e);
    edgesByLane.set(e.lineKey, list);
  }

  const chains: TimeChain[] = [];
  for (const [lineKey, edges] of edgesByLane.entries()) {
    const nodeKeys = new Set<string>();
    for (const edge of edges) {
      if (eventByKey.has(edge.from)) nodeKeys.add(edge.from);
      if (eventByKey.has(edge.to)) nodeKeys.add(edge.to);
    }
    const steps = [...nodeKeys]
      .map((k) => eventByKey.get(k)!)
      .sort((a, b) => Date.parse(a.at ?? '') - Date.parse(b.at ?? '') || a.key.localeCompare(b.key));
    if (steps.length >= 2) {
      chains.push({
        lineKey,
        lineLabel: laneByKey.get(lineKey) ?? lineKey,
        steps,
        edgeCount: edges.length,
      });
    }
  }
  return chains.sort((a, b) => b.steps.length - a.steps.length || a.lineLabel.localeCompare(b.lineLabel, 'zh'));
}
