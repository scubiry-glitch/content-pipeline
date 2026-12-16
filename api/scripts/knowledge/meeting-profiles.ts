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
  subjectMode = false,
) {
  const roster = await rosterForBusiness(db, ws, docs);
  const facts = subjectMode
    ? await (
        await import('../../src/modules/content-library/index.js')
      ).readMeetingSubjectFacts(
        db,
        ws,
        docs.map((m) => m.id),
      )
    : [];
  docs = roster.docs;
  const subjectDocs = docs.map((m) => ({ ...m, subjectFacts: facts.filter((t) => t.meetingId === m.id) }));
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
  const subjectArrival = subjectMode
    ? applyProfiles(businessPlan(subjectDocs, scopes, history, deny, ranked), arrivalProfiles, scopes, ranked)
    : arrival;
  const subjectCold = subjectMode
    ? applyProfiles(businessPlan(subjectDocs, scopes, [], deny, coldRank), coldProfiles, scopes, coldRank)
    : cold;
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
    rosterDocs: docs,
    subjectArrival,
    subjectCold,
    stats: {
      ...roster.stats,
      subjectMeetings: new Set(facts.map((t) => t.meetingId)).size,
      firstSubject: subjectArrival.filter((t) => t.reason === 'subject').length,
      coldSubject: subjectCold.filter((t) => t.reason === 'subject').length,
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

// Descriptive counts only. Use the reference labels after prediction and never pass the result into scoring.
export function subjectReach(
  docs: BusinessMeeting[],
  catalog: BusinessScope[],
  refs: { meetingId: string; scopeId: string }[],
  deny: ReadonlySet<string>,
) {
  const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
  const labels = catalog
    .filter((s) => s.status === 'active')
    .map((s) => ({
      ...s,
      name: norm(s.name),
      aliases: (s.aliases ?? []).map(norm),
    }));
  const rows = docs.map((m) => {
    const text = norm(m.text);
    const contains = (name: string) => name.length >= 2 && text.includes(name);
    const actual = new Set(refs.filter((t) => t.meetingId === m.id).map((t) => t.scopeId));
    return labels
      .filter((s) => !deny.has(m.id + ':' + s.id))
      .map((s) => ({
        kind: s.kind,
        reference: actual.has(s.id),
        named: contains(s.name),
        alias: s.aliases.some(contains),
      }));
  });
  function stats(kind?: BusinessScope['kind']) {
    const selected = rows.map((row) => row.filter((s) => !kind || s.kind === kind));
    const count = (matches: (s: (typeof selected)[number][number]) => boolean) =>
      selected.filter((row) => row.some(matches)).length;
    return {
      named: count((s) => s.named),
      includingAliases: count((s) => s.named || s.alias),
      referenced: count((s) => s.reference),
      referenceNamed: count((s) => s.reference && s.named),
      referenceIncludingAliases: count((s) => s.reference && (s.named || s.alias)),
    };
  }
  return { any: stats(), project: stats('project'), client: stats('client') };
}
