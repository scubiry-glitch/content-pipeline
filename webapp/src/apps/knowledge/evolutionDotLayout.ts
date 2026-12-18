import type { buildPanorama, Edge, MapPoint } from './evolutionPanorama';

export type Panorama = ReturnType<typeof buildPanorama>;
export type Dot = { point: MapPoint; x: number; y: number };

// 先按阶段分带，再按本段内的实际连通关系分组。跨段边只连接端点，不决定段内层级。
function tiles(nodes: MapPoint[], edges: Edge[], main: Set<MapPoint>) {
  const neighbors = new Map(nodes.map((n) => [n, new Set<MapPoint>()]));
  const after = new Map(nodes.map((n) => [n, new Set<MapPoint>()]));
  const degree = new Map(nodes.map((n) => [n, 0]));
  for (const { from, to } of edges) {
    if (!neighbors.has(from) || !neighbors.has(to) || after.get(from)!.has(to)) continue;
    neighbors.get(from)!.add(to);
    neighbors.get(to)!.add(from);
    after.get(from)!.add(to);
    degree.set(to, degree.get(to)! + 1);
  }
  const seen = new Set<MapPoint>();
  const result = [];
  for (const start of nodes) {
    if (seen.has(start)) continue;
    const group = [start];
    seen.add(start);
    for (const n of group)
      for (const other of neighbors.get(n)!) {
        if (!seen.has(other)) {
          seen.add(other);
          group.push(other);
        }
      }
    const queue = group.filter((n) => !degree.get(n));
    const layer = new Map<MapPoint, number>();
    for (const n of queue)
      for (const child of after.get(n)!) {
        layer.set(child, Math.max(layer.get(child) ?? 0, (layer.get(n) ?? 0) + 1));
        degree.set(child, degree.get(child)! - 1);
        if (!degree.get(child)) queue.push(child);
      }
    // 互引保留原方向，未能拓扑排序的端点在同列错开。
    const columns = new Map<number, MapPoint[]>();
    for (const n of group) {
      const level = layer.get(n) ?? 0;
      if (!columns.has(level)) columns.set(level, []);
      columns.get(level)!.push(n);
    }
    const primary = group.find((n) => main.has(n));
    const lead = primary ?? group.find((n) => n.event?.signalType === 'decision') ?? group.find((n) => n.event);
    result.push({ columns, lead, primary, rows: Math.max(...Array.from(columns.values(), (c) => c.length)) });
  }
  return result.sort((a, b) => Number(!!b.primary) - Number(!!a.primary));
}

export function layoutDots(map: Panorama, phase: boolean, zoom: number, available: number) {
  const main = new Set(map.columns.map((c) => c.point));
  const detailed = phase || zoom > 100;
  const byPhase = new Map<number, MapPoint[]>();
  for (const p of map.nodes) {
    if (p.isolated) continue;
    if (!byPhase.has(p.phase)) byPhase.set(p.phase, []);
    byPhase.get(p.phase)!.push(p);
  }
  const bands = [...byPhase]
    .sort(([a], [b]) => a - b)
    .map(([index, nodes]) => {
      const groups = tiles(nodes, map.edges, main);
      const rows = groups.reduce((sum, g) => sum + g.rows, 0);
      const lanes = Math.min(groups.length, Math.max(1, Math.ceil(rows / (detailed ? 12 : 27))), detailed ? 4 : 2);
      const depth = Math.max(1, ...groups.map((g) => Math.max(...g.columns.keys())));
      const unit = Math.max(detailed ? 158 : 91, Math.min(8, depth) * (detailed ? 37 : 26) + 40);
      return { index, groups, lanes, width: lanes * unit, left: 0 };
    });
  const natural = bands.reduce((s, b) => s + b.width, 0);
  const width = Math.max(available, natural);
  const dots = new Map<MapPoint, Dot>();
  const captions: { point: MapPoint; x: number; y: number; width: number }[] = [];
  let left = 0,
    height = 0;
  const pitch = zoom > 100 ? 30 : phase ? 25 : 19;
  for (const band of bands) {
    band.left = left;
    band.width *= width / natural;
    const unit = band.width / band.lanes;
    const floors = Array<number>(band.lanes).fill(34);
    for (const group of band.groups) {
      const lane = floors.indexOf(Math.min(...floors));
      const x0 = left + lane * unit;
      if (group.lead && (detailed || group.primary)) {
        captions.push({ point: group.lead, x: x0 + unit / 2, y: floors[lane] + 9, width: unit - 10 });
        floors[lane] += 28;
      }
      const depth = Math.max(...group.columns.keys());
      // 长链折行，避免单一深链把其他阶段挤出视野。
      for (const [level, list] of group.columns) {
        const line = Math.floor(level / 9);
        const col = line % 2 ? 8 - (level % 9) : level % 9;
        const x = depth ? x0 + 19 + (col * (unit - 38)) / Math.min(8, depth) : x0 + unit / 2;
        list.forEach((point, i) => {
          const y = floors[lane] + (line * group.rows + (group.rows - list.length) / 2 + i + 0.5) * pitch;
          dots.set(point, { point, x, y });
        });
      }
      floors[lane] += (Math.floor(depth / 9) + 1) * group.rows * pitch + (detailed ? 10 : 2);
    }
    height = Math.max(height, ...floors);
    left += band.width;
  }
  return { dots, captions, bands, width, height: height + 12 };
}

export function wirePath(a: Dot, b: Dot) {
  const sign = Math.sign(b.x - a.x);
  if (!sign) return `M${a.x} ${a.y} C${a.x + 18} ${a.y} ${b.x + 18} ${b.y} ${b.x + 6} ${b.y}`;
  if (a.point.phase !== b.point.phase) {
    const level = 52;
    return `M${a.x} ${a.y - 5} Q${a.x} ${level} ${a.x + sign * 10} ${level} H${b.x - sign * 10} Q${b.x} ${level} ${b.x} ${b.y - 7}`;
  }
  const mid = (a.x + b.x) / 2;
  return `M${a.x + sign * 4} ${a.y} C${mid} ${a.y} ${mid} ${b.y} ${b.x - sign * 7} ${b.y}`;
}
