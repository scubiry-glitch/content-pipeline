import type { PivotSource } from './knowledgeApi';

export interface AxisEntry {
  id: string;
  name: string;
}
export interface AxisLane {
  key: string;
  label: string;
  subjects: AxisEntry[];
  concepts: AxisEntry[];
  tier: string;
}
export interface AxisEvent {
  key: string;
  id: string;
  kind: PivotSource;
  title: string;
  at: string | null;
  lineKeys: string[];
}
export interface AxisData {
  lanes: AxisLane[];
  events: AxisEvent[];
  undated: AxisEvent[];
  edges: { from: string; to: string; kind: string; lineKey: string; lagDays: number; basis: 'temporal' }[];
  lineEdges: { from: string; to: string; type: string; mechanism: string; basis: 'cached' | 'temporal' }[];
}
const day = 86400000,
  left = 180,
  width = 840,
  rowHeight = 42;

export function axisLayout(data: AxisData, lanes: AxisLane[], conceptId = '') {
  const memberEvents = new Map(lanes.map((l) => [l.key, [] as AxisEvent[]]));
  for (const event of data.events) {
    if (!event.at || !Number.isFinite(Date.parse(event.at))) continue;
    for (const key of event.lineKeys) memberEvents.get(key)?.push(event);
  }
  let min = Infinity,
    max = -Infinity;
  for (const members of memberEvents.values()) {
    for (const e of members) {
      const time = Date.parse(e.at!);
      min = Math.min(min, time);
      max = Math.max(max, time);
    }
  }
  const hasDates = Number.isFinite(min);
  if (hasDates && min === max) {
    min -= day;
    max += day;
  }
  const position = (at: string) => left + 16 + ((Date.parse(at) - min) / (max - min)) * (width - 32);
  let nextY = 30,
    lastConcept: string | undefined;
  const headings: { label: string; y: number }[] = [];
  const rows = lanes.map((lane) => {
    const group = lane.concepts.find((c) => c.id === conceptId) ?? lane.concepts[0];
    if ((group?.id ?? '') !== lastConcept) {
      lastConcept = group?.id ?? '';
      headings.push({ label: group?.name ?? '未挂概念', y: nextY + 12 });
      nextY += 24;
    }
    const y = nextY + 16;
    nextY += rowHeight;
    const points = (memberEvents.get(lane.key) ?? [])
      .map((event) => ({ event, x: position(event.at!) }))
      .sort((a, b) => a.x - b.x || a.event.key.localeCompare(b.event.key));
    return { lane, points, byKey: new Map(points.map((p) => [p.event.key, p])), y };
  });
  const shortRange = max - min < 2 * day;
  const ticks = hasDates
    ? [min, (min + max) / 2, max].map((time, i) => {
        const iso = new Date(time).toISOString();
        return {
          x: position(iso),
          label: shortRange ? iso.slice(0, 16).replace('T', ' ') : iso.slice(0, 10),
          anchor: i === 0 ? ('start' as const) : i === 2 ? ('end' as const) : ('middle' as const),
        };
      })
    : [];
  const byKey = new Map(rows.map((row) => [row.lane.key, row]));
  const arrows: { key: string; path: string; label: string; basis: 'cached' | 'temporal' }[] = [];
  for (const edge of data.edges) {
    const row = byKey.get(edge.lineKey);
    const from = row?.byKey.get(edge.from),
      to = row?.byKey.get(edge.to);
    if (!row || !from || !to) continue;
    const x1 = from.x,
      x2 = to.x,
      y = row.y - 4;
    arrows.push({
      key: JSON.stringify([edge.lineKey, edge.from, edge.to]),
      path: `M ${x1} ${y} Q ${(x1 + x2) / 2} ${y - 24} ${x2} ${y}`,
      label: from.event.title + ' → ' + to.event.title + ' · 时序候选 · ' + edge.lagDays + ' 天',
      basis: 'temporal',
    });
  }
  for (const edge of data.lineEdges) {
    const a = byKey.get(edge.from),
      b = byKey.get(edge.to);
    if (!a?.points.length || !b?.points.length) continue;
    const x1 = a.points[a.points.length - 1].x,
      x2 = b.points[0].x;
    arrows.push({
      key: JSON.stringify([edge.from, edge.to, edge.type, edge.basis]),
      path: `M ${x1} ${a.y} C ${x1} ${(a.y + b.y) / 2} ${x2} ${(a.y + b.y) / 2} ${x2} ${b.y}`,
      label: [a.lane.label + ' → ' + b.lane.label, edge.type, edge.mechanism].filter(Boolean).join(' · '),
      basis: edge.basis,
    });
  }
  return { rows, headings, ticks, arrows, height: nextY + 14, width: left + width };
}
