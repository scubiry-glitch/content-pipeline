export type ResolvePositionOwner = (ref: string) => string | undefined;

type Item = { kind: string; sides?: ({ by?: unknown; stance?: unknown } | null)[] };

export function partitionConsensus<T extends Item>(items: T[], resolve: ResolvePositionOwner) {
  const agreements: T[] = [], divergences: T[] = [], singleAttribution: T[] = [], unverifiedAttribution: T[] = [];
  for (const item of items) {
    if (item.kind === 'consensus') agreements.push(item);
    if (item.kind !== 'divergence') continue;

    const sides = Array.isArray(item.sides) ? item.sides : [];
    const refs = sides[0]?.by;
    const owner = Array.isArray(refs) && typeof refs[0] === 'string' ? resolve(refs[0]) : undefined;
    // A missing or ambiguous attribution must not turn a reported second party into the first speaker.
    const sameOwner = owner && sides.length >= 2 &&
      sides.every(side => typeof side?.stance === 'string' && side.stance.trim() &&
        Array.isArray(side.by) && side.by.length > 0 && side.by.every(ref => typeof ref === 'string' && resolve(ref) === owner));
    if (sameOwner) { singleAttribution.push(item); continue; }

    const owners = sides.map(side => Array.isArray(side?.by)
      ? side.by.map(ref => typeof ref === 'string' ? resolve(ref) : undefined) : []);
    const independent = sides.length >= 2 && sides.every((side, index) =>
      typeof side?.stance === 'string' && side.stance.trim() && owners[index].length > 0 &&
      owners[index].every(owner => owner && owners.every((other, j) => j === index || !other.includes(owner))));
    if (independent) divergences.push(item);
    else unverifiedAttribution.push(item);
  }
  return { agreements, divergences, singleAttribution, unverifiedAttribution };
}
