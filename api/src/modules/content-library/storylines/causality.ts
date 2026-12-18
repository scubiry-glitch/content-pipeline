// storylines/causality.ts — 因果 A：确定性时序（ADR-006 P5.1）
//
// 只用时间先后推断"候选因果"，不调用 LLM（机制解释是 P5.2 的因果 B）。
//
// 线内：成员按 (时间, 角色序) 排列；相距不超过 simultaneousHours（默认 12 小时）的事件视为同一步、同时发生，彼此不连边
//       （实测：同一场会议的录音与随后导入的会议纪要相差几分钟到几小时，不能当成因果）；
//       每个时刻的事件连向下一个时刻的事件。边的类型由目标事件的角色决定：
//         mention → raised_again，decision → led_to_decision，death → closed，其他 → followed。
// 域内（一组故事线，如同一 scope）：比较各线的活跃区间 [首事件, 末事件]：
//   - chain    链式域：按开始时间排列后，每条线都在上一条线结束之后（允许 handoffToleranceDays 的交叠）开始；
//               相邻线之间给出 handoff 边；
//   - parallel 并列域：至少一半的线对在时间上交叠；
//   - mixed    介于两者之间；
//   - single   只有一条有时间跨度的线；
//   - insufficient 有线但都只有一个时间点（无法判断先后交接或并行）；empty 没有带时间的线。
// 只有一个时间点的线（pointLines）不参与形状判定：点和点永远不会交叠，算进去会把一切都误判成链式。
// 所有输出顺序确定；没有时间戳的事件不参与推断（列入 undated）。

export interface CausalEvent {
  id: string;
  role: string;
  at: string | null;
  sourceId: string;
}

export type CausalEdgeKind = 'raised_again' | 'led_to_decision' | 'closed' | 'followed';

export interface CausalEdge {
  from: string;
  to: string;
  kind: CausalEdgeKind;
  lagDays: number;
  basis: 'temporal';
}

export interface LineCausality {
  steps: Array<{ at: string; eventIds: string[] }>;
  edges: CausalEdge[];
  undated: string[];
  span: { start: string; end: string } | null;
}

const ROLE_RANK: Record<string, number> = { birth: 0, mention: 1, decision: 2, death: 3 };
const DAY = 86_400_000;
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function edgeKind(role: string): CausalEdgeKind {
  if (role === 'mention') return 'raised_again';
  if (role === 'decision') return 'led_to_decision';
  if (role === 'death') return 'closed';
  return 'followed';
}

function roundDays(ms: number): number {
  return Math.round((ms / DAY) * 10) / 10;
}

export const DEFAULT_SIMULTANEOUS_HOURS = 12;

export function inferLineCausality(events: CausalEvent[], simultaneousHours = DEFAULT_SIMULTANEOUS_HOURS, stepsOnly = false): LineCausality {
  const dated = events
    .filter((e) => e.at && Number.isFinite(Date.parse(e.at)))
    .map((e) => ({ e, t: Date.parse(e.at!) }))
    .sort((a, b) => a.t - b.t || cmp(a.e.id, b.e.id));
  const datedIds = new Set(dated.map((x) => x.e.id));
  const undated = events.filter((e) => !datedIds.has(e.id)).map((e) => e.id).sort(cmp);
  const window = Math.max(0, simultaneousHours) * 3_600_000;
  const groups: Array<{ t: number; events: CausalEvent[] }> = [];
  for (const x of dated) {
    const last = groups[groups.length - 1];
    if (last && x.t - last.t <= window) last.events.push(x.e);
    else groups.push({ t: x.t, events: [x.e] });
  }
  const steps = groups.map((g) => ({
    t: g.t,
    events: g.events.sort((a, b) => (ROLE_RANK[a.role] ?? 9) - (ROLE_RANK[b.role] ?? 9) || cmp(a.id, b.id)),
  }));

  const edges: CausalEdge[] = [];
  for (let i = 0; !stepsOnly && i + 1 < steps.length; i++) {
    const lagDays = roundDays(steps[i + 1].t - steps[i].t);
    for (const from of steps[i].events) {
      for (const to of steps[i + 1].events) {
        edges.push({ from: from.id, to: to.id, kind: edgeKind(to.role), lagDays, basis: 'temporal' });
      }
    }
  }

  return {
    steps: steps.map((s) => ({ at: new Date(s.t).toISOString(), eventIds: s.events.map((e) => e.id) })),
    edges,
    undated,
    span: steps.length ? { start: new Date(steps[0].t).toISOString(), end: new Date(steps[steps.length - 1].t).toISOString() } : null,
  };
}

export interface DomainLine {
  id: string;
  label: string;
  span: { start: string; end: string } | null;
}

export type DomainShape = 'chain' | 'parallel' | 'mixed' | 'single' | 'insufficient' | 'empty';

export interface DomainCausality {
  shape: DomainShape;
  lines: Array<DomainLine & { order: number }>;
  overlapRatio: number;
  handoffs: Array<{ from: string; to: string; gapDays: number }>;
  undatedLines: string[];
  pointLines: string[];
}

export function classifyDomain(lines: DomainLine[], handoffToleranceDays = 7): DomainCausality {
  const withTime = lines
    .filter((l) => l.span)
    .map((l) => ({ ...l, s: Date.parse(l.span!.start), e: Date.parse(l.span!.end) }));
  const undatedLines = lines.filter((l) => !l.span).map((l) => l.id).sort(cmp);
  const pointLines = withTime.filter((l) => l.e <= l.s).map((l) => l.id).sort(cmp);
  const dated = withTime.filter((l) => l.e > l.s).sort((a, b) => a.s - b.s || a.e - b.e || cmp(a.id, b.id));
  const ordered = dated.map((l, i) => ({ id: l.id, label: l.label, span: l.span, order: i + 1 }));
  const base = { lines: ordered, overlapRatio: 0, handoffs: [], undatedLines, pointLines };

  if (dated.length === 0) return { shape: pointLines.length ? 'insufficient' : 'empty', ...base };
  if (dated.length === 1) return { shape: 'single', ...base };

  const tol = handoffToleranceDays * DAY;
  let pairs = 0;
  let overlapping = 0;
  for (let i = 0; i < dated.length; i++) {
    for (let j = i + 1; j < dated.length; j++) {
      pairs++;
      // 区间交叠超过容差才算并行
      if (Math.min(dated[i].e, dated[j].e) - Math.max(dated[i].s, dated[j].s) > tol) overlapping++;
    }
  }
  const overlapRatio = Math.round((overlapping / pairs) * 1000) / 1000;

  let isChain = true;
  const handoffs: DomainCausality['handoffs'] = [];
  for (let i = 0; i + 1 < dated.length; i++) {
    const gap = dated[i + 1].s - dated[i].e;
    if (gap < -tol) isChain = false;
    handoffs.push({ from: dated[i].id, to: dated[i + 1].id, gapDays: roundDays(gap) });
  }

  const shape: DomainShape = isChain ? 'chain' : overlapRatio >= 0.5 ? 'parallel' : 'mixed';
  return { shape, lines: ordered, overlapRatio, handoffs: shape === 'chain' ? handoffs : [], undatedLines, pointLines };
}
