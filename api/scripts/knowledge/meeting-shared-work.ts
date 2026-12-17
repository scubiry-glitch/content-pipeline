import {
  type EvolutionInput,
  type EvolutionPath,
} from '../../src/modules/meeting-notes/scope/evolutionGraph.js';
import { sharedWork } from '../../src/modules/meeting-notes/scope/sharedWork.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

type Trial = EvolutionInput &
  Pick<Parameters<typeof freezeStack>[0], 'refs' | 'catalog' | 'deny'> & {
    base?: Record<'first' | 'back', Proposal[]>;
    isolated?: Proposal[];
    isolatedFirst?: Proposal[];
  };

export function sharedWorkStudy(input: Trial, paths: EvolutionPath[], first: boolean) {
  const links = sharedWork(input, paths, first);
  const data = { ...input, roots: new Set<string>() };
  const blind = { ...data, refs: [] };
  const baseline = { name: 'baseline', rows: input.base?.[first ? 'first' : 'back'] ?? [] };
  const prior = freezeStack(blind, [baseline], first);
  const isolated = freezeStack(
    blind,
    [{ name: 'isolated', rows: (first ? input.isolatedFirst : input.isolated) ?? [] }],
    first,
  );
  function evaluate(kind: 'exact' | 'context' | 'control' | 'combined') {
    const linksOfKind = links.filter((p) => (kind === 'combined' ? p.kind !== 'control' : p.kind === kind));
    const proposals: Proposal[] = [];
    const targets = new Set<string>();
    function suggest(target: string, source: string) {
      targets.add(target);
      const pick = isolated.kept.get(source)?.find((s) => s.kind === 'project' && !s.novel);
      if (!pick || (first && !prior.kept.get(source)?.some((s) => s.id === pick.id))) return;
      proposals.push({ meeting: target, scope: pick.id });
    }
    for (const pair of linksOfKind) {
      if (pair.opposed) continue;
      suggest(pair.later, pair.earlier);
      if (!first) suggest(pair.earlier, pair.later);
    }
    const frozen = freezeStack(data, [baseline, { name: kind, rows: proposals }], first);
    const layer = frozen.frozen[1];
    const score = { hit: 0, conflict: 0, unknown: 0, excluded: 0, multiple: 0 };
    const labels = (id: string) =>
      new Set(frozen.refs.filter((r) => r.meetingId === id && r.kind === 'project').map((r) => r.scopeId));
    for (const { earlier, later } of linksOfKind) {
      const a = labels(earlier),
        b = labels(later);
      if (a.size > 1 || b.size > 1) score.multiple++;
      else if (
        [...a, ...b].some((id) => data.deny.has(earlier + ':' + id) || data.deny.has(later + ':' + id))
      )
        score.excluded++;
      else if (!a.size || !b.size) score.unknown++;
      else if (a.has([...b][0])) score.hit++;
      else score.conflict++;
    }
    return {
      pairs: linksOfKind.length,
      ...score,
      opposed: linksOfKind.filter((p) => p.opposed).length,
      targets: targets.size,
      gaps: [...targets].filter((id) => !prior.kept.has(id)).length,
      competing: layer.competing,
      covered: layer.covered,
      gain: frozen.score(layer.gain).project,
    };
  }
  return {
    baseline: prior.kept.size,
    exact: evaluate('exact'),
    context: evaluate('context'),
    control: evaluate('control'),
    combined: evaluate('combined'),
  };
}
