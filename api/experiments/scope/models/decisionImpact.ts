import { verifiedEvolution, type EvolutionInput } from '../../../scripts/knowledge/scope/evolutionGraph.js';
import type { GroundedDependency } from './logicReplay.js';

type Link = Pick<EvolutionInput['edges'][number], 'id' | 'from' | 'to' | 'at' | 'meeting' | 'layer' | 'rel'>;
type Action = 'review' | 'checkBlocker' | 'checkRelease' | 'context' | 'relatedWork';
export type DecisionImpact = {
  trigger: string;
  action: Action;
  meeting: string;
  prior: string;
  target: string;
  directPair: boolean;
  path: string[];
};

// A signal on an earlier decision may affect pre-existing dependent work.
// This is a review trail, never a statement of causality or an instruction to change state.
const signals = new Map<string, [Action, string?]>([
  ['based_on', ['relatedWork']],
  ['supersedes', ['review']],
  ['cancels', ['review']],
  ['completes', ['checkRelease']],
  ['falsifies', ['review', 'underpins']],
  ['re_raises', ['checkBlocker', 'blocks']],
  ['resolves', ['checkRelease', 'blocks']],
  ['confirms', ['context', 'underpins']],
]);

export function decisionImpact(
  input: EvolutionInput,
  first: boolean,
  dependencies: GroundedDependency[] = [],
): DecisionImpact[] {
  const { byId, family, nodes, links, ordered } = verifiedEvolution(input);
  const children = new Map<string, Link[]>();
  for (const entries of links.values())
    for (const e of entries) {
      if (e.rel !== 'based_on' && e.rel !== 'implements') continue;
      const list = children.get(e.to) ?? [];
      list.push(e);
      children.set(e.to, list);
    }
  // Only bilateral claims recovered by replayLogic are eligible. Keep the
  // dependency direction, never infer an obligation from a stated cause or conflict.
  for (const d of dependencies) {
    const src = nodes.get(d.from),
      dst = nodes.get(d.to);
    if (
      d.workspace !== input.workspace ||
      !src ||
      !dst ||
      src.meeting !== d.meeting ||
      family.get(src.meeting) === family.get(dst.meeting) ||
      byId.get(src.meeting)!.day <= byId.get(dst.meeting)!.day
    )
      continue;
    const list = children.get(d.to) ?? [];
    list.push({ ...d, id: JSON.stringify([d.rel, d.from, d.to]) });
    children.set(d.to, list);
  }
  const result: DecisionImpact[] = [];
  for (const event of ordered) {
    const signal = signals.get(event.rel);
    if (!signal) continue;
    const [action, bridge] = signal;
    const cutoff = input.runs.get(event.meeting);
    const known = (at?: string) => !first || !!(cutoff && at && at <= cutoff);
    const available = (e: Link) => {
      const dst = nodes.get(e.to)!;
      return (
        known(e.at) &&
        known(byId.get(e.meeting)?.when) &&
        known(dst.at) &&
        known(byId.get(dst.meeting)?.when) &&
        (e.from.startsWith('mn.meeting:') || known(nodes.get(e.from)?.at))
      );
    };
    if (!available(event)) continue;
    const direct = new Set(
      ordered
        .filter((e) => e.meeting === event.meeting && available(e))
        .map((e) => family.get(nodes.get(e.to)!.meeting)),
    );
    const day = byId.get(event.meeting)!.day;
    const earlier = (e: Link) =>
      byId.get(e.meeting)!.day < day && family.get(e.meeting) !== family.get(event.meeting) && available(e);
    const retired = new Set(
      ordered
        .filter((e) => ['supersedes', 'completes', 'cancels'].includes(e.rel) && earlier(e))
        .map((e) => e.to),
    );
    const roots = bridge
      ? (links.get(event.to) ?? [])
          .filter((e) => e.layer === 'L1' && e.rel === bridge && available(e))
          .map((e) => ({ key: e.to, path: [event.id, e.id] }))
      : [{ key: event.to, path: [event.id] }];
    // Breadth first, one shortest explanation per event and affected item. Never traverse
    // a new decision made on/after the triggering day or another copy of a meeting.
    const queue = roots.map((r) => ({ ...r, used: new Set([family.get(nodes.get(r.key)!.meeting)!]) }));
    const seen = new Set(roots.map((r) => r.key));
    for (let n = 0; n < queue.length; n++) {
      const { key, path, used } = queue[n];
      if (retired.has(key)) continue;
      for (const edge of children.get(key) ?? []) {
        const local = edge.layer === 'L1';
        const group = family.get(edge.meeting)!;
        if (event.rel === 'completes' && path.length === 1 && edge.rel !== 'depends_on') continue;
        if (!earlier(edge) || seen.has(edge.from) || retired.has(edge.from) || (!local && used.has(group)))
          continue;
        seen.add(edge.from);
        const trail = [...path, edge.id];
        result.push({
          trigger: event.rel,
          action,
          meeting: event.meeting,
          prior: edge.meeting,
          target: edge.from,
          directPair: direct.has(group),
          path: trail,
        });
        queue.push({ key: edge.from, path: trail, used: new Set([...used, group]) });
      }
    }
  }
  return result;
}
