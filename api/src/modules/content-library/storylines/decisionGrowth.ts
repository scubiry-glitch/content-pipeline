import { ownerIds } from './subjectRouting.js';
import { createHash } from 'node:crypto';
import { sourceKey, type AggregateLine, type Evidence } from './aggregation.js';

// 输入已按工作区、可见范围和项目边界分开。只沿已生效的决定到决定关系，
// 不靠同场或共同主体传递。多条前序必须全部可见并落在同一个起点。
export function attachDecisionPaths(
  sorted: Evidence[],
  lines: AggregateLine[],
  assigned: Set<string>,
  subjects: Map<string, string>,
) {
  const decisions = sorted.filter(
    (n) => n.kind === 'meeting_signal' && n.signalType === 'decision' && !n.projectConflict,
  );
  if (!decisions.some((n) => n.predecessors?.length)) return;
  const byId = new Map(decisions.map((n) => [n.id, n]));
  const owners = new Map(lines.flatMap((l) => l.members.map((m) => [sourceKey(m.node), l] as const)));
  const children = new Map<string, Evidence[]>();
  const pending = new Map<Evidence, Set<string>>();
  const ready: Evidence[] = [];
  const roots = new Map<string, AggregateLine | Evidence>();
  for (const n of decisions) {
    const parents = new Set(n.predecessors?.map((p) => p.id));
    if (!parents.size) {
      ready.push(n);
      continue;
    }
    pending.set(n, parents);
    for (const id of parents) {
      const parent = byId.get(id);
      if (!parent || parent.meetingId === n.meetingId) continue;
      if (!children.has(id)) children.set(id, []);
      children.get(id)!.push(n);
    }
  }
  // 缺端点与环路不会入队。已经有议题的决定不能被其他分支夺走。
  const groups = new Map<AggregateLine | Evidence, Evidence[]>();
  for (const node of ready) {
    const owner = owners.get(sourceKey(node));
    const prior = new Set(node.predecessors?.map((p) => roots.get(p.id)));
    const anchor = owner ?? (!prior.size ? node : prior.size === 1 ? [...prior][0] : undefined);
    if (!anchor) continue;
    roots.set(node.id, anchor);
    if (!owner) {
      if (!groups.has(anchor)) groups.set(anchor, []);
      groups.get(anchor)!.push(node);
    }
    for (const child of children.get(node.id) ?? []) {
      const remaining = pending.get(child)!;
      remaining.delete(node.id);
      if (!remaining.size) ready.push(child);
    }
  }
  for (const [anchor, nodes] of groups) {
    let line: AggregateLine;
    if ('members' in anchor) line = anchor;
    else {
      if (nodes.length < 2) continue;
      const key =
        'auto:' +
        createHash('sha256')
          .update(JSON.stringify(['decision', anchor.id]))
          .digest('hex');
      line = { key, label: anchor.title, subjects: [], topicId: null, fixed: true, members: [] };
      lines.push(line);
    }
    for (const node of nodes) {
      line.members.push({ node, origins: [line.key] });
      assigned.add(sourceKey(node));
    }
    const ids = nodes.flatMap((n) => ownerIds(n, subjects));
    line.subjects = [...new Set([...line.subjects, ...ids])].sort();
  }
}
