export function identifiableName(value: string | undefined | null): string {
    const name = (value || '').normalize('NFKC').trim();
    return /^(?:说话[人者]|发言[人者]|参会[人者]|参与者|讲话人|speaker|participant|spk)[\s_#:\-]*[\d零〇一二三四五六七八九十甲乙丙丁a-z]*$|^(?:未知|匿名|不详|参会人员|我方|对方|unknown|n\/a|p\d+|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.test(name) ? '' : name;
}

export type LanePerson = { id?: string; name: string };
export type ReviewedName = { reviewed: boolean; canonicalName: string | null; confirmedId?: string | null };

/** Match an event's person reference to a lane in this meeting. Human bindings take precedence. */
export function makeLaneResolver(
  participants: LanePerson[],
  names: Record<string, string>,
  reviews: Record<string, ReviewedName>,
): (ref: string) => string | undefined {
  const ids = new Set<string>();
  const byName = new Map<string, string | null>();
  const byConfirmedId = new Map<string, string | null>();
  const register = (index: Map<string, string | null>, key: string, id: string) => {
    if (!key) return;
    index.set(key, index.has(key) && index.get(key) !== id ? null : id);
  };
  for (const person of participants) {
    if (!person.id) continue;
    ids.add(person.id);
    register(byName, identifiableName(person.name), person.id);
    const review = reviews[person.name];
    if (review?.reviewed) {
      register(byName, identifiableName(review.canonicalName), person.id);
      if (review.confirmedId) register(byConfirmedId, review.confirmedId, person.id);
    }
  }
  return (ref) => {
    if (typeof ref !== 'string' || !ref) return undefined;
    if (byConfirmedId.has(ref)) return byConfirmedId.get(ref) || undefined;
    if (ids.has(ref)) return ref;
    const rawName = typeof names[ref] === 'string' && names[ref] ? names[ref] : ref;
    const review = reviews[rawName];
    const key = identifiableName(review?.reviewed ? review.canonicalName || rawName : rawName);
    if (byName.has(key)) return byName.get(key) || undefined;
    // Historical pN references use the current meeting's original roster numbering.
    const slot = /^p([1-9]\d*)$/i.exec(ref)?.[1];
    if (!slot) return undefined;
    const localId = 'local:' + slot;
    if (ids.has(localId)) return localId;
    const ordered = participants[Number(slot) - 1]?.id;
    return ordered && !/^(?:local:|p)\d+$/i.test(ordered) ? ordered : undefined;
  };
}
