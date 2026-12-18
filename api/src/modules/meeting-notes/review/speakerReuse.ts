import type { DatabaseAdapter } from '../types.js';
import type { MeetingParticipantCandidate } from './profileCandidates.js';
import { readIdentitySource } from './identitySource.js';
import { key, turnsFor, type Quote } from './speakerRetrieval.js';
import { titleOf } from './speakerDialogue.js';
import { checkMentions } from './speakerRounds.js';

type Binding = { label: string; id: string; name: string; aliases: string[] | null };
type Prior = {
  id: string;
  title: string;
  date: string | null;
  same_day: boolean;
  content: string;
  bindings: Binding[];
};
type Match = { candidate: MeetingParticipantCandidate; quotes: Quote[] };
type Turns = ReturnType<typeof turnsFor>;
const base = (s: string) => key(s).replace(/-视频中发言人-\d+$/, '');
const room = (s: string) => /^(?:\d{2,5}[-－]|.*(?:会议室|洽谈室|接待室))/.test(s) || /-视频中发言人-\d+$/.test(s);
const personal = (s: string) =>
  !room(s) &&
  !/说话人|发言人|speaker|主持人|参会者|与会者|老师|会议|例会|用户|手机|iphone|ipad|android|匿名|访客|管理员|团队|办公室|同学|总$|经理$|代表$|^\d+$/i.test(
    s,
  ) &&
  /^(?:[a-z][a-z0-9._-]{2,39}|[\u4e00-\u9fa5]{2,4}(?:\([^)]+\))?)$/i.test(key(s));

function addresses(turns: Turns, label: string) {
  const hits = new Map<string, number[]>();
  turns.forEach((t, i) => {
    if (
      !i ||
      key(t.speaker) !== key(label) ||
      key(turns[i - 1].speaker) === key(label) ||
      t.line - turns[i - 1].line > 5
    )
      return;
    const title = titleOf(turns[i - 1].text);
    if (!title || turns.some((r) => key(r.speaker) === key(label) && r.text.includes(title))) return;
    hits.set(title, [...(hits.get(title) ?? []), i]);
  });
  return hits;
}

// 个人账号按已核记录回查；房间只在同日、有共同个人账号、称呼应答吻合时提名。
export async function confirmedMatches(
  db: DatabaseAdapter,
  workspaceId: string,
  meetingId: string,
  doc: ReturnType<typeof readIdentitySource>,
  labels: string[],
) {
  const result = new Map<string, Match>();
  const active = labels.filter((s) => personal(s) || room(s));
  if (!active.length) return result;
  const history = await db.query(
    `SELECT a.id,a.title,a.content,left(a.metadata->>'occurred_at',10) AS date,
   (left(a.metadata->>'occurred_at',10) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    AND left(a.metadata->>'occurred_at',10)=left(cur.metadata->>'occurred_at',10)) AS same_day,
   jsonb_agg(jsonb_build_object('label',p.raw_label,'id',z.id,'name',z.canonical_name,'aliases',z.aliases)) bindings
 FROM assets cur JOIN assets a ON a.workspace_id=$1 AND a.id<>cur.id
 JOIN mn_meeting_participants p ON p.meeting_id=a.id
 JOIN mn_people z ON z.workspace_id=$1 AND z.id=p.confirmed_person_id
 WHERE cur.workspace_id=$1 AND cur.id=$2 AND NOT cur.is_deleted AND NOT a.is_deleted
 AND a.type='meeting_minutes' AND a.content<>cur.content
 AND p.status='confirmed' AND p.confirmed_at IS NOT NULL AND p.metadata->>'source' IS DISTINCT FROM 'attendance_review'
 AND CASE WHEN p.metadata ? 'identityEvidence' THEN
       p.metadata#>>'{identityEvidence,personId}'=z.id::text
       AND p.metadata#>>'{identityEvidence,sourceHash}'=encode(sha256(convert_to(a.content,'UTF8')),'hex')
     ELSE
       p.metadata#>>'{nameRepairReview,proof,target}'=z.id::text
       AND p.metadata#>>'{nameRepairReview,sourceHash}'=encode(sha256(convert_to(a.content,'UTF8')),'hex')
     END
 AND lower(regexp_replace(regexp_replace(normalize(p.raw_label,NFKC),'[[:space:]]','','g'),'-视频中发言人-[0-9]+$',''))=ANY($3::text[])
 AND coalesce(z.metadata->>'person_kind','person')='person' AND z.metadata->>'is_person' IS DISTINCT FROM 'false'
 GROUP BY a.id,cur.id ORDER BY max(p.confirmed_at) DESC`,
    [workspaceId, meetingId, [...new Set(active.map(base))]],
  );
  const now = turnsFor(doc, active[0]);
  const accounts = new Set(now.filter((t) => personal(t.speaker)).map((t) => key(t.speaker)));
  const matches = new Map<string, Map<string, Match>>();
  for (const h of history.rows as Prior[]) {
    if (!Array.isArray(h.bindings) || !h.bindings.length) continue;
    const prior = turnsFor(readIdentitySource(h.content), h.bindings[0].label);
    const common = prior.some((t) => accounts.has(key(t.speaker)));
    for (const label of active) {
      const own = now.filter((t) => key(t.speaker) === key(label));
      if (!own.length) continue;
      const shared = room(label);
      if (shared && (!h.same_day || !common)) continue;
      const currentCalls = shared ? addresses(now, label) : new Map<string, number[]>();
      for (const b of h.bindings) {
        if (base(label) !== base(b.label) || (!shared && key(label) !== key(b.label))) continue;
        let current = [own[0]],
          previous = prior.filter((t) => key(t.speaker) === key(b.label)).slice(0, 1);
        if (!previous.length) continue;
        let reason = '同一账号在其他会议已确认，仍需核对本场使用人';
        if (shared) {
          const oldCalls = addresses(prior, b.label);
          const titles = [...currentCalls.keys()].filter((n) => oldCalls.has(n));
          if (titles.length !== 1 || currentCalls.size !== 1) continue;
          const title = titles[0],
            indices = currentCalls.get(title)!,
            last = oldCalls.get(title)![0];
          if (
            indices.length < 2 &&
            !indices.some(
              (i) =>
                accounts.has(key(now[i - 1].speaker)) && key(now[i - 1].speaker) === key(prior[last - 1].speaker),
            )
          )
            continue;
          current = indices.slice(0, 2).flatMap((i) => [now[i - 1], now[i]]);
          previous = [prior[last - 1], prior[last]];
          reason = '同日同房间，两场均回应“' + title + '”，编号可能换人';
        }
        const choices = matches.get(label) ?? new Map<string, Match>();
        matches.set(label, choices);
        if (choices.has(b.id)) continue;
        const quotes: Quote[] = [
          ...current.map((t) => ({
            meetingId,
            title: '本场',
            speaker: t.speaker,
            target: key(t.speaker) === key(label),
            line: t.line,
            text: t.text.slice(0, 220),
          })),
          ...previous.map((t) => ({
            meetingId: h.id,
            title: h.title,
            speaker: t.speaker,
            speakerId: key(t.speaker) === key(b.label) ? b.id : undefined,
            target: false,
            line: t.line,
            text: t.text.slice(0, 220),
          })),
        ];
        const sources = [meetingId, h.id].map((id) => ({
          meetingId: id,
          title: id === meetingId ? '本场' : h.title,
          date: id === meetingId ? null : h.date,
          excerpts: quotes
            .filter((q) => q.meetingId === id)
            .map((q) => ({ line: q.line, text: q.speaker + ' · ' + q.text })),
        }));
        choices.set(b.id, {
          quotes,
          candidate: {
            person: {
              id: b.id,
              canonicalName: b.name,
              aliases: b.aliases ?? [],
              role: null,
              org: null,
              personKind: 'person',
            },
            score: shared ? 0.65 : 0.85,
            reasons: [reason],
            sources,
          },
        });
      }
    }
  }
  for (const [label, choices] of matches) {
    if (choices.size !== 1) continue;
    const match = [...choices.values()][0],
      person = match.candidate.person;
    const own = now.filter((t) => key(t.speaker) === key(label));
    if (!checkMentions(own, [[person.canonicalName, ...person.aliases]]).blocked.size) result.set(label, match);
  }
  return result;
}

// 复用原引文索引，避免同一行两次计证。新加入的会议随 quotes 进入外发审计。
export function includePriorQuotes(quotes: Quote[], match?: Match) {
  return (match?.quotes ?? []).map((q) => {
    const existing = quotes.find((t) => t.line === q.line && t.meetingId === q.meetingId);
    if (!existing) return quotes.push(q);
    if (q.speakerId) existing.speakerId = q.speakerId;
    return quotes.indexOf(existing) + 1;
  });
}
