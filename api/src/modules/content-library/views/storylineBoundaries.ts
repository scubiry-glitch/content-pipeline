import { DEFAULT_SIMULTANEOUS_HOURS } from '../storylines/causality.js';
import type { EvolutionEvent } from './storylineEvolution.js';

type Group = { ids: string[]; at: string };
type Link = { from?: string; to: string; rel: string; at: string; cross: boolean; meetingId: string };
type Boundary = { at: number; reason: string; anchor: string; basis: string[] };

// 时间组只决定可切分位置。每个切点保留触发它的可见事件，不能用评分或条数补足阶段。
export function storylineBoundaries(groups: Group[], events: Map<string, EvolutionEvent>, links: Link[]) {
  const groupOf = new Map(groups.flatMap((g, i) => g.ids.map((id) => [id, i] as const)));
  const signals = groups.map(() => [] as Link[]);
  const references = new Set<string>(),
    downstream = new Set<string>(),
    actions = new Set<string>();
  for (const e of links) {
    const i = e.from
      ? groupOf.get(e.from)
      : groups.findIndex((g) => {
          const elapsed = Date.parse(e.at) - Date.parse(g.at);
          return elapsed >= 0 && elapsed <= DEFAULT_SIMULTANEOUS_HOURS * 3600000;
        });
    if (i == null || i < 0) continue;
    const target = groupOf.get(e.to);
    if (e.cross && (target == null || target >= i)) continue;
    if (e.cross && e.from && e.rel === 'based_on') {
      references.add(e.from);
      downstream.add(e.to);
    }
    if (e.from && e.rel === 'implements') actions.add(e.from);
    signals[i].push(e);
  }
  // 议题只是目标的代理。连续两个独立会议作出同一议题下的多数决策，才把它视为稳定方向。
  const directions = new Map<number, [string, string]>();
  let previous: { topic: string; family: string; index: number; key: string } | undefined;
  let established: string | undefined;
  groups.forEach((g, index) => {
    const decisions = g.ids.map((id) => events.get(id)!).filter((e) => e.signalType === 'decision');
    if (!decisions.length) return;
    const topics = new Map<string, EvolutionEvent[]>();
    for (const e of decisions) {
      const topic = e.agenda?.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
      if (!topic || !e.family) continue;
      if (!topics.has(topic)) topics.set(topic, []);
      topics.get(topic)!.push(e);
    }
    const majority = [...topics].find(([, items]) => items.length > decisions.length / 2);
    if (!majority) {
      previous = undefined;
      return;
    }
    const [topic, items] = majority;
    if (previous?.topic === topic && items.some((e) => e.family !== previous!.family)) {
      if (established && established !== topic)
        directions.set(previous.index, [previous.key, items.find((e) => e.family !== previous!.family)!.key]);
      established = topic;
    }
    previous = { topic, family: items[0].family!, index, key: items[0].key };
  });

  const cuts: Boundary[] = [];
  const handoffs = new Set<string>();
  let contested = false;
  let previousConflict = new Set<string>();
  groups.forEach((g, i) => {
    const marks = signals[i];
    const cross = marks.filter((e) => e.cross);
    const replace = cross.find((e) => e.rel === 'supersedes' && e.from);
    const chain = cross.find(
      (e) =>
        e.rel === 'based_on' &&
        e.from &&
        (references.has(e.to) || downstream.has(e.from) || events.get(e.from)?.pinned),
    );
    const deliveries = cross.filter((e) => e.rel === 'completes' || e.rel === 'cancels');
    const confirmed = new Set(deliveries.map((d) => d.to)).size > 1;
    const delivered = deliveries.find((e) => actions.has(e.to) || events.get(e.to)?.pinned || confirmed);
    const blockers = marks.filter((e) => e.rel === 'blocks').map((e) => e.to);
    const disputes = marks.flatMap((e) => (e.rel === 'contested_by' && e.from ? [e.from] : []));
    const affected = [...new Set([...blockers, ...disputes])].filter(
      (id) => groupOf.get(id) === i && events.get(id)?.signalType === 'decision',
    );
    const opposition = blockers.length > 0 && disputes.length > 0 && affected.length >= 2;
    const topics = new Set(affected.map((id) => events.get(id)?.agenda?.trim()).filter((v): v is string => !!v));
    const continued = [...topics].some((topic) => previousConflict.has(topic));
    const reversal = cross.find(
      (e) => ['falsifies', 'invalidates', 'resolves'].includes(e.rel) && (events.get(e.to)?.pinned || opposition),
    );
    const shift = directions.get(i);
    function add(reason: string, anchor: string, basis: string[]) {
      cuts.push({ at: i, reason, anchor, basis: [...new Set(basis)] });
    }
    if (!i) add('起点', g.ids[0], []);
    else if (replace) add('决定更替', replace.from!, [replace.to, replace.from!]);
    else if (chain) add('跨会决策延续', chain.from!, [chain.to, chain.from!]);
    else if (delivered) {
      // 独立汇报以汇报日期为准，不把被引用的旧承诺移动到新阶段。
      add(
        delivered.rel === 'completes' ? '履约完成' : '取消履约',
        delivered.from ?? g.ids[0],
        deliveries.map((d) => d.to),
      );
    } else if (shift) add('决策议题转移', shift[0], shift);
    else if (reversal)
      add(reversal.rel === 'resolves' ? '关键问题解决' : '关键前提被推翻', reversal.from ?? g.ids[0], [
        reversal.to,
      ]);
    else if (opposition && !contested && !continued) add('阻塞与分歧集中出现', affected[0], affected);
    if (opposition) {
      contested = true;
      previousConflict = topics;
      handoffs.clear();
    } else if (replace || chain || shift || delivered || cross.some((e) => e.rel === 'resolves')) {
      contested = false;
      previousConflict.clear();
    } else if (contested) {
      // 后续至少两场不同来源的执行承接、或跨会进展和当场执行相互印证，才允许再次识别矛盾转折。
      for (const mark of marks) {
        if (mark.rel !== 'implements' || !mark.from) continue;
        const family = events.get(mark.from)?.family;
        if (family) handoffs.add(family);
      }
      if (
        handoffs.size >= 2 ||
        (cross.some((e) => e.rel === 'progresses') && marks.some((e) => e.rel === 'implements'))
      )
        contested = false;
    }
  });
  return cuts;
}
