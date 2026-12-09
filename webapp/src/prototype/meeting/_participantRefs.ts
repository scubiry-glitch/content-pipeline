import { makeLaneResolver, type ReviewedName } from '../../../../api/src/modules/meeting-notes/review/participantLane';
import type { Participant } from './_fixtures';

export { makeLaneResolver };
export { tensionSpeakerRefs } from '../../../../api/src/modules/meeting-notes/review/participantLane';
export type { ReviewedName };

type RosterPerson = { name: string; id?: string; role?: string; initials?: string; tone?: string; speakingPct?: number };
const internalRef = /^(?:p\d+|local:\d+|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i;

export function makeMeetingParticipantLookup(
  roster: RosterPerson[], names: Record<string, string>, reviews: Record<string, ReviewedName>,
): (ref: string) => Participant {
  const resolveLane = makeLaneResolver(roster, names, reviews);
  const byId = new Map(roster.filter(person => person.id).map(person => [person.id!, person]));
  return (value) => {
    const ref = String(value ?? '').replace(/\s*[（(]#t\d+[)）]\s*$/i, '').trim();
    let person = byId.get(resolveLane(ref) ?? ref);
    if (!person) {
      const slot = /^p([1-9]\d*)$/i.exec(ref)?.[1];
      const ordered = slot ? roster[Number(slot) - 1] : undefined;
      if (ordered && !ordered.id) person = ordered;
    }
    const raw = person?.name || (typeof names[ref] === 'string' ? names[ref] : ref);
    const review = reviews[raw];
    const label = review?.reviewed && review.canonicalName ? review.canonicalName : raw;
    const name = label && !internalRef.test(label) && label !== '?' ? label : '参会人（待确认）';
    return {
      id: person?.id || ref, name, role: person?.role || '',
      initials: name.startsWith('参会人（') ? '?' : person?.initials || name.slice(0, 1),
      tone: person?.tone === 'warm' || person?.tone === 'cool' ? person.tone : 'neutral',
      speakingPct: person?.speakingPct ?? 0,
    };
  };
}

/** Cross-meeting views receive a public label or an unresolved identifier, without a meeting roster. */
export const sourceParticipant = makeMeetingParticipantLookup([], {}, {});
