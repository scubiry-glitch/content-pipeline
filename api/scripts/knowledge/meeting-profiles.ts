import type { Client } from 'pg';
import { rosterForBusiness } from '../../src/modules/meeting-notes/scope/rosterForBusiness.js';
import {
  type BusinessMeeting,
  type BusinessScope,
  businessPlan,
} from '../../src/modules/meeting-notes/scope/businessScope.js';
import {
  applyProfiles,
  scopeProfiles,
  type Feedback,
} from '../../src/modules/meeting-notes/scope/scopeProfiles.js';

type Rank = NonNullable<Parameters<typeof businessPlan>[4]>;

export async function learnFromFeedback(
  db: Client,
  ws: string,
  docs: BusinessMeeting[],
  scopes: BusinessScope[],
  training: Set<string>,
  history: { meetingId: string; scopeId: string; confirmed: boolean; boundAt: string }[],
  deny: Set<string>,
  ranked: Rank,
  coldRank: Rank,
) {
  const roster = await rosterForBusiness(db, ws, docs);
  docs = roster.docs;
  const first = businessPlan(docs, scopes, history, deny, ranked);
  const back = businessPlan(docs, scopes, [], deny, coldRank);
  const rejected = await db.query(
    `select meeting_id::text as "meetingId",scope_id::text as "scopeId",
 to_char(decided_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
 from mn_scope_suggestions where workspace_id=$1 and state='rejected' and decided_at is not null
 and meeting_id::text=any($2::text[])`,
    [ws, [...training]],
  );
  const feedback: Feedback[] = [
    ...history
      .filter((h) => training.has(h.meetingId))
      .map((h) => ({
        meetingId: h.meetingId,
        scopeId: h.scopeId,
        at: h.boundAt,
        signal: h.confirmed ? ('confirmed' as const) : ('recorded' as const),
      })),
    ...rejected.rows.map((r) => ({ ...r, signal: 'rejected' as const })),
  ];
  // Cold replay can use directly evidenced prior episodes, never past predictions from the learner.
  const direct: Feedback[] = back
    .filter((t) => t.reason === 'execution')
    .map((t) => ({
      meetingId: t.meeting,
      scopeId: t.scope,
      at: docs.find((m) => m.id === t.meeting)!.when,
      signal: 'direct',
    }));
  const arrivalProfiles = scopeProfiles(docs, scopes, feedback, deny);
  const coldProfiles = scopeProfiles(docs, scopes, direct, deny);
  const arrival = applyProfiles(first, arrivalProfiles, scopes, ranked);
  const cold = applyProfiles(back, coldProfiles, scopes, coldRank);
  const available = (signal: Feedback['signal']) =>
    docs.filter((m) =>
      feedback.some(
        (r) =>
          r.at &&
          r.at < m.when &&
          r.signal === signal &&
          r.meetingId !== m.id &&
          docs.some((d) => d.id === r.meetingId && d.when && d.when < m.when && d.text !== m.text),
      ),
    ).length;
  return {
    arrival,
    cold,
    stats: {
      ...roster.stats,
      confirmedAvailable: available('confirmed'),
      recordedAvailable: available('recorded'),
      rejectedAvailable: available('rejected'),
      firstAdditions: arrival.length - first.length,
      coldAdditions: cold.length - back.length,
      firstCandidates: [...arrivalProfiles.values()].flat().filter((r) => r.action === 'bind').length,
      coldCandidates: [...coldProfiles.values()].flat().filter((r) => r.action === 'bind').length,
    },
  };
}
