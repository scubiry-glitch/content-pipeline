import { matchesAction } from '../runs/staged/actionVersion.js';
import type { StageRelation, StageEndpoint } from '../../content-library/index.js';
import { sourceLocator } from './actionSources.js';
import { eligibleSubject } from './scopeDiscovery.js';
import type { MeetingClue } from './subjectGrowth.js';
import type { SuggestDb } from './suggestRepository.js';

type Activity = {
  actor?: string | null;
  rawName?: string | null;
  workspace: string;
  meeting: string;
  key: string;
  quote: string;
  turns: number[];
  created: string;
  changed: string;
  task?: string;
  statement?: string;
  publishedRun?: string;
};
type Run = {
  actionVersions?: unknown;
  workspace: string;
  meeting: string;
  runId?: string;
  at: string;
  title?: string;
  assigned?: boolean;
};
export type SeriesFact = {
  workspace: string;
  meeting: string;
  at: string;
  name: string;
  entity: string;
  key: string;
  quote: string;
  direct: boolean;
  activity?: { key: string; quote: string };
  needsHeading?: true;
  namedInSpeech?: true;
  companyFocus?: 'heading' | 'task' | 'speech';
};
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const revoked = /仅作参考|仅供参考|不参与|不涉及|终止合作|不再合作|退出合作|仅提及/;
const veto =
  /仅作参考|作为参考|仅供参考|不参与|不涉及|终止合作|不再合作|退出合作|仅提及|举例|例如|比如|竞品对比|备选/;

// A name copied into an action is insufficient. Recover a separate word of
// the stated task in its own speech after removing the company name.
const words = new Intl.Segmenter('zh', { granularity: 'word' });
function quotesTask(task: string, quote: string, name: string) {
  const spoken = norm(quote).replaceAll(name, ' ');
  return [...words.segment(norm(task).replaceAll(name, ' '))].some(
    ({ segment, isWordLike }) =>
      isWordLike && segment.length >= 2 && /\p{L}/u.test(segment) && spoken.includes(segment),
  );
}

// A recurring named business subject can be a related party even when no
// commitment was assigned to it. Do not infer who pays, performs or owns a project.
export function organizationSeries(
  workspace: string,
  meetings: MeetingClue[],
  runs: Run[],
  facts: StageRelation[],
  endpoints: StageEndpoint[],
  actions: Activity[] = [],
): SeriesFact[] {
  if (!workspace) return [];
  const docs = new Map(meetings.map((m) => [m.id, m]));
  const byId = new Map(facts.filter((f) => f.workspaceId === workspace).map((f) => [f.id, f]));
  const results: SeriesFact[] = [];
  for (const r of runs) {
    const m = docs.get(r.meeting);
    if (
      !m?.ingestedAt ||
      r.workspace !== workspace ||
      !r.at ||
      !r.runId ||
      r.at < m.ingestedAt ||
      veto.test(r.title ?? '')
    )
      continue;
    const title = norm(r.title ?? '');
    const local = endpoints.filter(
      (e) =>
        e.workspaceId === workspace &&
        e.meetingId === m.id &&
        e.entity &&
        !!e.name &&
        byId.get(e.id)?.runId === r.runId,
    );
    if (!local.length) continue;
    const text = m.text.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');
    const body = norm(text)
      .split(/[。!?;\n]/)
      .map((t) => t.trim());
    const visible = sourceLocator(text);
    const original = text === m.text ? visible : sourceLocator(m.text);
    const locate = (quote: string, turns: number[]) => {
      if (!quote || veto.test(quote)) return;
      const hit = visible(quote, turns);
      return hit && original(quote, turns)?.turn === hit.turn ? hit : undefined;
    };
    const work = actions.flatMap((a) => {
      if (
        a.workspace !== workspace ||
        a.meeting !== m.id ||
        !a.key ||
        !a.created ||
        !a.changed ||
        a.created < m.ingestedAt! ||
        a.changed < a.created ||
        (r.actionVersions == null ? a.changed > r.at : !matchesAction(r, a))
      )
        return [];
      const hit = locate(a.quote, a.turns);
      return hit ? [{ ...a, turn: hit.turn }] : [];
    });
    const witnessed: {
      e: StageEndpoint;
      f: StageRelation;
      turn: number;
      context: string;
      titled: boolean;
    }[] = [];
    for (const e of local) {
      const f = byId.get(e.id)!;
      if (
        e.side !== 'subject' ||
        !['company', 'organization'].includes(e.entityType) ||
        !e.id ||
        !f.createdAt ||
        f.createdAt < m.ingestedAt ||
        f.createdAt > r.at ||
        f.meetingId !== m.id ||
        f.subject !== e.name ||
        !f.quote ||
        f.quote !== e.quote ||
        !f.predicate ||
        !f.object
      )
        continue;
      const n = norm(e.name);
      if (
        (n.length < 3 && e.entityType !== 'company') ||
        !eligibleSubject(n, n) ||
        local.some((x) => norm(x.name) === n && (x.entity !== e.entity || x.entityType !== e.entityType))
      )
        continue;
      const lines = body.filter(
        (t) => t.includes(n) && (!title || !t.includes(title)) && t.length >= n.length + 4,
      );
      if (
        new Set(lines.filter((t) => !veto.test(t) && eligibleSubject(n, t, t))).size < 2 ||
        body.some((t) => t.includes(n) && revoked.test(t))
      )
        continue;
      const hit = locate(f.quote, f.turns);
      if (hit) witnessed.push({ e, f, ...hit, titled: eligibleSubject(n, title, title) });
    }
    // Each statement must add both a new utterance and a distinct claim.
    // Include short names when checking competition for a longer name.
    const competing = new Set(
      local
        .filter((e) => e.side === 'subject' && ['company', 'organization'].includes(e.entityType))
        .map((e) => e.entity),
    );
    function independentClaims(a: (typeof witnessed)[number], b: (typeof witnessed)[number]) {
      return (
        a.e.entity === b.e.entity &&
        a.e.name === b.e.name &&
        a.turn !== b.turn &&
        a.f.id !== b.f.id &&
        norm(a.f.quote) !== norm(b.f.quote) &&
        (norm(a.f.predicate) !== norm(b.f.predicate) || norm(a.f.object) !== norm(b.f.object))
      );
    }
    for (const current of witnessed) {
      const { e, f, turn, context, titled } = current;
      const n = norm(e.name);
      if (n.length < 3) {
        // A short company name can also be the prefix of several branches.
        // Never put its facts in the ordinary title or continuation pool.
        if (
          local.some(
            (x) =>
              (x.entity === e.entity && norm(x.name) !== n) ||
              (x.entity !== e.entity && norm(x.name).includes(n)),
          )
        )
          continue;
        const direct = eligibleSubject(n, norm(f.quote), f.quote);
        const task =
          r.assigned &&
          work.find(
            (a) =>
              a.task &&
              a.publishedRun === r.runId &&
              eligibleSubject(n, norm(a.task), a.task) &&
              !veto.test(a.task) &&
              quotesTask(a.task, a.quote, n) &&
              (direct
                ? a.turn !== turn
                : witnessed.some(
                    (b) =>
                      independentClaims(current, b) &&
                      b.turn === a.turn &&
                      sameStatement(b.context, b.f.quote, a.quote),
                  )),
          );
        if (!direct && !titled && !task) continue;
        results.push({
          workspace,
          meeting: m.id,
          at: r.at,
          name: e.name,
          entity: e.entity,
          key: f.id,
          quote: f.quote,
          direct,
          companyFocus: titled ? 'heading' : task ? 'task' : 'speech',
          ...(!titled && task ? { activity: { key: task.key, quote: task.quote } } : {}),
        });
        continue;
      }
      let activity: SeriesFact['activity'];
      if (!titled) {
        // An action must refer to the same business statement, not merely
        // the same meeting. The second turn corroborates the institution.
        const others = witnessed.filter((b) => independentClaims(current, b));
        if (!others.length) continue;
        const action = work.find((a) => a.turn === turn && sameStatement(context, f.quote, a.quote));
        if (!action) {
          // Continuation only. It cannot start a series with another untitled meeting.
          if (competing.size !== 1 || !others.some((b) => others.some((c) => independentClaims(b, c))))
            continue;
        } else {
          if (
            local.some(
              (b) =>
                b.entity !== e.entity &&
                b.side === 'subject' &&
                b.turns?.includes(turn) &&
                sameStatement(context, b.quote, action.quote),
            )
          )
            continue;
          activity = { key: action.key, quote: action.quote };
        }
      }
      const namedInSpeech =
        titled &&
        !veto.test(context) &&
        eligibleSubject(n, norm(context), context) &&
        !local.some(
          (b) => b.entity !== e.entity && b.turns?.includes(turn) && norm(context).includes(norm(b.name)),
        );
      results.push({
        ...(namedInSpeech ? { namedInSpeech: true as const } : {}),
        ...(!titled && !activity ? { needsHeading: true as const } : {}),
        ...(activity ? { activity } : {}),
        workspace,
        meeting: m.id,
        at: r.at,
        name: e.name,
        entity: e.entity,
        key: f.id,
        quote: f.quote,
        direct: eligibleSubject(n, norm(f.quote), f.quote),
      });
    }
  }
  return results;
}

function sameStatement(context: string, claim: string, action: string) {
  if (!claim || !action) return false;
  const compact = (s: string) =>
    norm(s)
      .replace(/\s+/g, '')
      .replace(/[。!?;]+$/, '');
  const x = compact(claim),
    y = compact(action);
  if (!x || !y) return false;
  return norm(context)
    .split(/[。!?;\n]/)
    .some((s) => {
      const row = compact(s);
      const a = row.indexOf(x),
        b = row.indexOf(y);
      if (veto.test(s) || a < 0 || b < 0 || a !== row.lastIndexOf(x) || b !== row.lastIndexOf(y))
        return false;
      const start = Math.max(a, b),
        end = Math.min(a + x.length, b + y.length);
      return end > start && row.slice(start, end).replace(/[\p{P}\p{S}]/gu, '').length >= 4;
    });
}

export async function readSeriesActivity(db: SuggestDb, ws: string, ids: string[]): Promise<Activity[]> {
  if (!ws || !ids.length) return [];
  const { rows } = await db.query(
    `WITH activity AS (
  SELECT d.workspace_id,d.meeting_id,'mn.decision:'||d.id::text AS key,d.metadata->>'quote' AS quote,
    d.anchor_turns,d.created_at,d.updated_at,NULL::text AS task,d.title AS statement,d.proposer_person_id::text AS actor,d.proposer_raw_name AS owner
  FROM mn_decisions d WHERE d.workspace_id=$1 AND d.meeting_id::text=ANY($2::text[])
    AND d.source='staged' AND d.node_status='active' AND d.retracted_at IS NULL
    AND d.confidentiality IN ('public','internal') AND d.is_current AND d.superseded_by_id IS NULL
    AND d.metadata->>'origin' IS DISTINCT FROM 'summary' AND NOT (d.metadata ? 'summaryConflict')
    AND length(trim(d.title))>0
  UNION ALL
  SELECT c.workspace_id,c.meeting_id,'mn.commitment:'||c.id::text,c.evidence_refs->0->>'quote',
    c.anchor_turns,c.created_at,c.updated_at,c.text,c.text,c.person_id::text,c.raw_name
  FROM mn_commitments c WHERE c.workspace_id=$1 AND c.meeting_id::text=ANY($2::text[])
    AND c.source='staged' AND c.node_status='active' AND c.retracted_at IS NULL
    AND c.confidentiality IN ('public','internal') AND c.state IN ('on_track','at_risk','slipped','done')
    AND c.evidence_refs->0->>'source' IS NULL AND NOT c.evidence_refs @> '[{"source":"summary_conflict"}]'::jsonb
    AND length(trim(c.text))>0)
 SELECT x.workspace_id::text AS workspace,a.id AS meeting,x.key,x.quote,x.anchor_turns AS turns,x.task,x.statement,x.actor,x.owner AS "rawName",
    CASE WHEN x.task IS NOT NULL AND a.metadata#>>'{analysis,_generated,by}'='staged'
      AND a.metadata#>'{analysis,summary,actionItems}' @> jsonb_build_array(jsonb_build_object('what',x.task))
      THEN a.metadata#>>'{analysis,_generated,runId}' END AS "publishedRun",
    to_char(x.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created,
    to_char(x.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS changed
 FROM activity x JOIN assets a ON a.workspace_id=$1 AND a.id=x.meeting_id::text
 WHERE a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE AND a.confidentiality IN ('public','internal')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true' AND x.quote IS NOT NULL
 ORDER BY a.id,x.key`,
    [ws, ids],
  );
  return rows;
}

// A shared brand is not a specific branch. Reuse a short directory name
// only with an exact entity link and no children, even after a re-run.
export function specificCompany(
  fact: SeriesFact,
  scopes: {
    id: string;
    name: string;
    ownerEntity?: string;
    entityId?: string | null;
    parentId?: string | null;
  }[],
  other: { name: string }[],
) {
  if (!fact.companyFocus) return true;
  const name = norm(fact.name);
  const target = scopes.find((s) => norm(s.name) === name);
  if (
    target &&
    ((target.ownerEntity !== fact.entity && target.entityId !== fact.entity) ||
      scopes.some((s) => s.parentId === target.id))
  )
    return false;
  return ![...scopes, ...other].some((x) => norm(x.name) !== name && norm(x.name).includes(name));
}

// Resolve only the frozen facts. A recovered member can never become an
// independent heading or lend its inferred identity to another meeting.
export function corroboratedSeries(
  facts: SeriesFact[],
  families: ReadonlyMap<string, string>,
  compatible: (a: SeriesFact, b: SeriesFact) => boolean,
) {
  const compact = (s: string) => norm(s).replace(/\s+/g, '');
  const separate = (a: SeriesFact, b: SeriesFact) =>
    a.entity === b.entity &&
    norm(a.name) === norm(b.name) &&
    families.get(a.meeting) !== families.get(b.meeting) &&
    a.key !== b.key &&
    compact(a.quote) !== compact(b.quote) &&
    (!a.activity ||
      !b.activity ||
      (a.activity.key !== b.activity.key && compact(a.activity.quote) !== compact(b.activity.quote))) &&
    compatible(a, b);
  const heading = (a: SeriesFact) => !a.companyFocus && !a.activity && !a.needsHeading;
  const focus = (a: SeriesFact) => a.companyFocus === 'heading' || a.companyFocus === 'task';
  const accepted = new Set<SeriesFact>();
  for (const a of facts) {
    if (
      facts.some(
        (b) =>
          (a.companyFocus || b.companyFocus
            ? !!a.companyFocus && !!b.companyFocus && ((a.direct && focus(b)) || (b.direct && focus(a)))
            : a.direct || b.direct) &&
          (!a.needsHeading || heading(b)) &&
          (!b.needsHeading || heading(a)) &&
          separate(a, b),
      )
    )
      accepted.add(a);
  }
  // A clipped quote can omit the name. Require a second independent
  // titled source as well as the nearby mention and the multi-turn case.
  const titles = facts.filter(heading);
  for (const x of facts.filter((f) => f.needsHeading && !accepted.has(f))) {
    const peers = titles.filter((a) => separate(x, a));
    for (const a of peers) {
      const b = peers.find((b) => (a.namedInSpeech || b.namedInSpeech) && separate(a, b));
      if (b) accepted.add(x).add(a).add(b);
    }
  }
  return [...accepted];
}
