export function identifiableName(value: string | undefined | null): string {
    const name = (value || '').normalize('NFKC').trim();
    if (/^\d{1,3}(?::[0-5]\d){1,2}$/.test(name)) return '';
    return /^(?:说话[人者]|发言[人者]|参会[人者]|参与者|讲话人|speaker|participant|spk)[\s_#:\-]*[\d零〇一二三四五六七八九十甲乙丙丁a-z]*$|^(?:未知|匿名|不详|参会人员|我方|对方|unknown|n\/a|p\d+|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.test(name) ? '' : name;
}

export type LanePerson = { id?: string; name: string; rawLabel?: string };

/** C shows a reported position on its recorder's lane. B keeps the party whose position was reported. */
export function tensionSpeakerRefs(card: {
  between?: string[];
  sourceReview?: { kind: string; evidence?: Array<{ reported?: boolean; speaker?: string; party?: string }> };
}, resolve: (ref: string) => string | undefined): string[] {
  const review = card.sourceReview;
  const singleWithReportedSpeech = review?.kind === 'single' && review.evidence?.some(e => e.reported);
  if (review?.kind === 'documented' || singleWithReportedSpeech) {
    const lanes = new Set<string>();
    for (const evidence of review.evidence ?? []) {
      // Minutes can attribute a position to an institution while listing several of its staff.
      const author = evidence.speaker || (evidence.reported ? undefined : evidence.party);
      const lane = author && resolve(author);
      if (lane) lanes.add(lane);
    }
    return [...lanes];
  }
  if (review?.kind === 'unclear') {
    // A shared recording channel can contain both sides of an exchange.
    // Only place independently attributed statements on a participant's timeline.
    const lanes = new Set<string>();
    for (const evidence of review.evidence ?? []) {
      if (evidence.reported || !evidence.party) continue;
      const lane = resolve(evidence.party);
      const speaker = evidence.speaker && resolve(evidence.speaker);
      if (lane && (!speaker || speaker === lane)) lanes.add(lane);
    }
    return [...lanes];
  }
  if (review && ['channels', 'options', 'direct'].includes(review.kind)) {
    return (card.between ?? []).slice(0, 2).map(party => {
      if (resolve(party)) return party;
      const statements = (review.evidence ?? []).filter(e => e.party === party);
      const speaker = statements[0]?.speaker;
      if (!speaker || !statements.every(e => !e.reported && e.speaker === speaker)) return party;
      // B may append a role to the channel label. Match the recorded speaker only
      // when every attributed quotation supports that same label.
      const label = party.normalize('NFKC');
      if (!label.startsWith(speaker.normalize('NFKC') + '(') || !label.endsWith(')')) return party;
      return resolve(speaker) ?? party;
    });
  }
  if (review?.kind !== 'reported' || !review.evidence?.some(e => e.reported)) {
    return (card.between ?? []).slice(0, 2);
  }
  const speakers = review.evidence.map(e => e.reported ? e.speaker : e.speaker || e.party);
  return [...new Set(speakers.filter((ref): ref is string => Boolean(ref)).map(ref => resolve(ref) || ref))];
}
export type ReviewedName = { reviewed: boolean; canonicalName: string | null; confirmedId?: string | null; rejected?: boolean };

/** Match an event's person reference to a lane in this meeting. Human bindings take precedence. */
export function makeLaneResolver(
  participants: LanePerson[],
  names: Record<string, string>,
  reviews: Record<string, ReviewedName>,
): (ref: string) => string | undefined {
  const ids = new Set<string>();
  const byName = new Map<string, string | null>();
  const byConfirmedId = new Map<string, string | null>();
  const bySourceLabel = new Map<string, string | null>();
  const register = (index: Map<string, string | null>, key: string, id: string) => {
    if (!key) return;
    index.set(key, index.has(key) && index.get(key) !== id ? null : id);
  };
  for (const person of participants) {
    if (!person.id) continue;
    ids.add(person.id);
    register(byName, identifiableName(person.name), person.id);
    // A source label identifies a track within this transcript, including a numbered
    // recording channel. It does not bind the participant to a global person.
    const review = reviews[person.name];
    if (!review?.rejected && typeof person.rawLabel === 'string') register(bySourceLabel, person.rawLabel, person.id);
    if (!review?.rejected && /^(?:说话人|speaker)\s*(?:[a-z]|\d+)$/i.test(person.name)) {
      register(bySourceLabel, person.name, person.id);
    }
    if (review?.reviewed) {
      register(byName, identifiableName(review.canonicalName), person.id);
      if (review.confirmedId) register(byConfirmedId, review.confirmedId, person.id);
    }
  }
  return (ref) => {
    if (typeof ref !== 'string' || !ref) return undefined;
    if (byConfirmedId.has(ref)) return byConfirmedId.get(ref) || undefined;
    if (reviews[ref]?.rejected) return undefined;
    if (ids.has(ref)) return ref;
    const rawName = typeof names[ref] === 'string' && names[ref] ? names[ref] : ref;
    const review = reviews[rawName];
    if (review?.rejected) return undefined;
    const key = identifiableName(review?.reviewed ? review.canonicalName || rawName : rawName);
    if (byName.has(key)) return byName.get(key) || undefined;
    if (!review?.reviewed && !review?.rejected && bySourceLabel.has(rawName)) {
      return bySourceLabel.get(rawName) || undefined;
    }
    // Historical pN references use the current meeting's original roster numbering.
    const slot = /^p([1-9]\d*)$/i.exec(ref)?.[1];
    if (!slot) return undefined;
    const localId = 'local:' + slot;
    if (ids.has(localId)) return localId;
    const ordered = participants[Number(slot) - 1]?.id;
    return ordered && !/^(?:local:|p)\d+$/i.test(ordered) ? ordered : undefined;
  };
}
