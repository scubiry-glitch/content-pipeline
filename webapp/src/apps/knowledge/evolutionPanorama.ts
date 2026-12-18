import type { Evolution, EvolutionLink, StoryNode } from './storiesApi';

export type MapPoint = {
  key: string;
  event?: StoryNode;
  report?: EvolutionLink;
  external: boolean;
  phase: number;
  isolated: boolean;
};
export type Edge = { from: MapPoint; to: MapPoint; link: EvolutionLink; main: boolean };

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
      origin === destination ||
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
    edges.push({
      from,
      to,
      link,
      main: chain.get(to.key) === origin && link.cross && !lateral.has(link.rel) && link.rel !== 'reaffirms',
    });
  }
  const nodes = [...points.values()];
  const isolated = nodes.filter((n) => n.isolated);
  const { main, path } = trace(edges, scope?.lead ?? model.focus);
  const columns = main.map((point, i) => ({
    point,
    next: path[i],
    top: [] as Edge[],
    bottom: [] as Edge[],
  }));
  const byPoint = new Map(columns.map((c) => [c.point, c]));
  const extra: Edge[] = [];
  for (const edge of edges) {
    const a = byPoint.get(edge.from);
    const b = byPoint.get(edge.to);
    if (a?.next === edge) continue;
    if (a && !b) {
      const above = ['blocks', 'contested_by', 'rejected_at'].includes(edge.link.rel);
      (above ? a.top : a.bottom).push(edge);
    } else if (b && !a) b.top.push(edge);
    else extra.push(edge);
  }
  for (const c of columns) {
    c.top.sort(priority);
    c.bottom.sort(priority);
  }
  return { nodes, edges, isolated, columns, remaining: groups(extra) };
}

const lateral = new Set(['same_as', 'contested_by', 'blocks', 'rejected_at']);
function priority(a: Edge, b: Edge) {
  return (
    Number(b.link.cross) - Number(a.link.cross) ||
    Number(!!b.to.event) - Number(!!a.to.event) ||
    b.link.at.localeCompare(a.link.at)
  );
}

// 只沿真实相邻边读主链。阶段截断或原文缺失时，不能把缺口两边的决定直接连起来。
function trace(edges: Edge[], focus?: string) {
  const next = new Map(edges.filter((e) => e.main).map((e) => [e.from, e]));
  const targets = new Set([...next.values()].map((e) => e.to));
  let longest: Edge[] = [];
  for (const start of next.keys()) {
    if (targets.has(start)) continue;
    const path: Edge[] = [];
    const visited = new Set([start]);
    let node = next.get(start);
    while (node && !visited.has(node.to)) {
      path.push(node);
      visited.add(node.to);
      node = next.get(node.to);
    }
    if (path.length > longest.length) longest = path;
  }
  if (longest.length) return { main: [longest[0].from, ...longest.map((e) => e.to)], path: longest };
  // 没有跨会主链时优先展示阶段重点附近的一条有据关系，保留分歧与汇报的支线身份。
  const degree = new Map<MapPoint, number>();
  for (const e of edges)
    for (const n of [e.from, e.to]) {
      if (!n.external && n.event) degree.set(n, (degree.get(n) ?? 0) + 1);
    }
  const anchor =
    [...degree.keys()].find((n) => n.key === focus) ??
    [...degree.keys()].sort((a, b) => degree.get(b)! - degree.get(a)!)[0];
  if (!anchor) return { main: [], path: [] };
  const pair = edges
    .filter((e) => (e.from === anchor || e.to === anchor) && e.to.event && !lateral.has(e.link.rel))
    .sort(priority)[0];
  return pair ? { main: [pair.from, pair.to], path: [pair] } : { main: [anchor], path: [] };
}

// 每条剩余关系只进入一个连通分组，包括回边、平行证据和未落在主链上的独立分支。
function groups(edges: Edge[]) {
  const adjacent = new Map<MapPoint, Edge[]>();
  for (const edge of edges)
    for (const point of [edge.from, edge.to]) {
      if (!adjacent.has(point)) adjacent.set(point, []);
      adjacent.get(point)!.push(edge);
    }
  const seen = new Set<Edge>();
  const result: Edge[][] = [];
  for (const edge of edges) {
    if (seen.has(edge)) continue;
    const group = [edge];
    seen.add(edge);
    for (const e of group)
      for (const p of [e.from, e.to]) {
        for (const other of adjacent.get(p) ?? []) {
          if (!seen.has(other)) {
            group.push(other);
            seen.add(other);
          }
        }
        adjacent.delete(p);
      }
    result.push(group.sort(priority));
  }
  return result.sort((a, b) => b.length - a.length || priority(a[0], b[0]));
}
