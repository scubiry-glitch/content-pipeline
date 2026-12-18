import type { Evolution, EvolutionLink, StoryNode } from './storiesApi';

export type MapPoint = {
  key: string;
  event?: StoryNode;
  report?: EvolutionLink;
  external: boolean;
  phase: number;
  x: number;
  y: number;
  isolated: boolean;
};
type Edge = { from: MapPoint; to: MapPoint; link: EvolutionLink; main: boolean };

export function endpoints(link: EvolutionLink) {
  const reverse = link.cross || !link.from || ['implements', 'resolves', 'abstracted_from'].includes(link.rel);
  return {
    origin: link.origin ?? (reverse ? link.to : link.from!),
    destination: link.destination ?? (reverse ? link.from : link.to),
  };
}

// 每个原始事件一个点。独立汇报仅作原话入口，不增加事件数。
// 单阶段保留边界另一端，不继续扩散到外部节点的邻居。
export function buildPanorama(members: StoryNode[], model: Evolution, scope?: Evolution['phases'][number]) {
  const phases = new Map(model.phases.flatMap((p, i) => p.ids.map((id) => [id, i] as const)));
  const inside = new Set(scope?.ids ?? members.map((m) => m.key));
  const source = new Map(members.map((m) => [m.key, m]));
  const points = new Map<string, MapPoint>();
  const edges: Edge[] = [];
  const chain = new Map(model.spine?.slice(1).map((id, i) => [id, model.spine![i]]));
  const add = (key: string, phase: number, report?: EvolutionLink) => {
    let point = points.get(key);
    if (!point) {
      point = {
        key,
        event: report ? undefined : source.get(key),
        report,
        external: !report && !inside.has(key),
        phase,
        x: 0,
        y: 0,
        isolated: true,
      };
      points.set(key, point);
    }
    return point;
  };
  for (const m of members) if (inside.has(m.key)) add(m.key, phases.get(m.key) ?? 0);
  for (const link of model.links) {
    const { origin, destination } = endpoints(link);
    if (
      !source.has(origin) ||
      (destination && !source.has(destination)) ||
      !link.meetingId ||
      !Number.isSafeInteger(link.turn) ||
      link.turn < 1
    )
      continue;
    if (!inside.has(origin) && !(destination && inside.has(destination))) continue;
    const from = add(origin, phases.get(origin) ?? 0);
    const to = destination
      ? add(destination, phases.get(destination) ?? 0)
      : add('report:' + JSON.stringify([link.meetingId, link.turn, origin]), from.phase, link);
    from.isolated = to.isolated = false;
    edges.push({ from, to, link, main: chain.get(to.key) === origin });
  }
  const nodes = [...points.values()];
  const bands: { index: number; left: number; width: number; count: number }[] = [];
  const captions: { x: number; y: number; node: MapPoint }[] = [];
  let width = 0,
    height = 0;
  const connected = new Map<MapPoint, MapPoint[]>(),
    parents = new Map<MapPoint, number>();
  for (const { from, to } of edges) {
    if (from.phase !== to.phase) continue;
    if (!connected.has(from)) connected.set(from, []);
    connected.get(from)!.push(to);
    parents.set(to, (parents.get(to) ?? 0) + 1);
  }
  // 层级由有向边计算，时间只决定阶段顺序。同层按连通分量聚拢，互引时保留回边。
  const component = new Map<MapPoint, MapPoint>();
  function root(n: MapPoint) {
    let p = n;
    while (component.has(p)) p = component.get(p)!;
    if (p !== n) component.set(n, p);
    return p;
  }
  for (const { from, to } of edges) {
    const a = root(from),
      b = root(to);
    if (a !== b) component.set(b, a);
  }
  const order = new Map<MapPoint, number>();
  for (const id of model.spine ?? []) {
    const n = points.get(id);
    if (n) order.set(root(n), -1);
  }
  const byPhase = new Map<number, MapPoint[]>();
  for (const p of nodes) {
    if (!byPhase.has(p.phase)) byPhase.set(p.phase, []);
    byPhase.get(p.phase)!.push(p);
    if (!order.has(root(p))) order.set(root(p), order.size);
  }
  for (const [index, group] of [...byPhase].sort(([a], [b]) => a - b)) {
    const queue = group.filter((n) => !parents.has(n));
    for (const n of queue) {
      for (const child of connected.get(n) ?? []) {
        child.x = Math.max(n.x + 1, child.x);
        parents.set(child, parents.get(child)! - 1);
        if (!parents.get(child)) queue.push(child);
      }
    }
    const isolated = group.filter((n) => n.isolated);
    const groups = new Map<MapPoint, MapPoint[]>();
    for (const node of group.filter((n) => !n.isolated)) {
      const key = root(node);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(node);
    }
    // 聚焦单段时将独立的连通分量平铺，每组标出代表事件。全线按阶段自左向右排列。
    const tiles = [...groups].sort(([a], [b]) => order.get(a)! - order.get(b)!);
    const detailed = !!scope || byPhase.size === 1;
    const lanes = detailed && tiles.length > 0 ? Math.min(5, Math.ceil(Math.sqrt(tiles.length / 2))) : 1;
    const maxDepth = group.reduce((v, n) => Math.max(v, n.x), 1);
    const unit = detailed
      ? Math.max(174, maxDepth * 39 + 36)
      : Math.max(102, (maxDepth + 1) * 38 + 22, Math.ceil(Math.sqrt(group.length)) * 15);
    const bandWidth = Math.max(unit * lanes, detailed ? Math.ceil(Math.sqrt(isolated.length * 1.6)) * 14 + 20 : 0);
    const floors = Array(lanes).fill(28) as number[];
    for (const [, items] of tiles) {
      const lane = floors.indexOf(Math.min(...floors));
      const left = width + lane * unit;
      const columns = new Map<number, MapPoint[]>();
      for (const node of items) {
        if (!columns.has(node.x)) columns.set(node.x, []);
        columns.get(node.x)!.push(node);
      }
      const depth = Math.max(1, ...columns.keys());
      const rows = Math.max(...[...columns.values()].map((list) => list.length));
      if (detailed) {
        const title = items.find((n) => n.event?.signalType === 'decision') ?? items.find((n) => n.event)!;
        if (title) captions.push({ x: left + unit / 2, y: floors[lane] + 11, node: title });
        floors[lane] += 19;
      }
      for (const [layer, list] of columns) {
        list.forEach((p, i) => {
          p.x = columns.size === 1 ? left + unit / 2 : left + 20 + (layer * (unit - 40)) / depth;
          p.y = floors[lane] + (rows - list.length) * 8.5 + 9 + i * 17;
        });
      }
      floors[lane] += rows * 17 + (detailed ? 10 : 1);
    }
    const floor = Math.max(...floors);
    const tracks = Math.max(1, Math.floor((bandWidth - 20) / 14));
    isolated.forEach((n, i) => {
      n.x = width + bandWidth / 2 + ((i % tracks) - (Math.min(tracks, isolated.length) - 1) / 2) * 14;
      n.y = floor + 12 + Math.floor(i / tracks) * 14;
    });
    height = Math.max(height, floor + Math.ceil(isolated.length / tracks) * 14);
    bands.push({ index, left: width, width: bandWidth, count: group.filter((n) => n.event && !n.external).length });
    width += bandWidth;
  }
  return { nodes, edges, bands, captions, width: Math.max(width, 1), height: height + 19 };
}
