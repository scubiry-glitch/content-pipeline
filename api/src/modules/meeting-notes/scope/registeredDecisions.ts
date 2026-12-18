import { matchesAction, type ActionRun } from '../runs/staged/actionVersion.js';
import { buildStage0 } from '../runs/staged/stage0.js';
import { activityLocator, visibleActivityTurns } from './activityTurns.js';
import { speechParts } from './actionSources.js';
import { readSeriesActivity } from './organizationSeries.js';
import { tokenized } from './projectAgenda.js';
import { veto } from './projectProof.js';
import { eligibleSubject } from './scopeDiscovery.js';
import { generic } from './scopeEvidence.js';
import { meetingHeading, type MeetingClue } from './subjectGrowth.js';
import type { SuggestDb } from './suggestRepository.js';
import type { DeliveryPolicy, DeliveryScope } from './deliveryGrowth.js';

type Org = { workspace: string; id: string; name: string; created: string };
type Run = ActionRun & { title?: string };
type Witness = Org & {
  meeting: string;
  at: string;
  title: string;
  key: string;
  quote: string;
  statement: string;
  named: boolean;
  other: string;
};
const norm = (v: string) => v.normalize('NFKC').trim().toLowerCase();
const clean = (v: string) => norm(v).replace(/[\p{P}\p{S}\s]/gu, '');
const reject = (s: string) =>
  veto.test(s) ||
  /不再参与|不再合作|退出合作|撤回|取消|否决|未通过|仅作参考|参考案例|竞品|对标|借鉴|未入选/.test(s);
const distinct = (x: string, y: string) => !clean(x).includes(clean(y)) && !clean(y).includes(clean(x));
const words = new Intl.Segmenter('zh', { granularity: 'word' });

function titled(run: Run, orgs: Org[]) {
  const title = norm(meetingHeading(run.title ?? ''));
  if (!title || reject(title)) return;
  const names = orgs.filter(
    (o) => o.workspace === run.workspace && norm(o.name).length >= 2 && title.includes(norm(o.name)),
  );
  if (names.length !== 1) return;
  const [org] = names,
    n = norm(org.name);
  if (
    org.id &&
    n.length >= 3 &&
    !generic.test(n) &&
    eligibleSubject(n, title, title) &&
    tokenized(title).has(n)
  )
    return { org, n, title };
}

// A registry entry only supplies the institution's type and primary spelling.
// Never reuse its id as a content entity, project, or Scope id.
export function registeredDecisions(
  workspace: string,
  docs: MeetingClue[],
  runs: Run[],
  orgs: Org[],
  actions: Awaited<ReturnType<typeof readSeriesActivity>>,
) {
  const out: Witness[] = [];
  if (!workspace) return out;
  for (const m of docs) {
    const local = runs.filter((r) => r.workspace === workspace && r.meeting === m.id);
    if (local.length !== 1) continue;
    const [r] = local;
    if (!r.runId || !m.ingestedAt || !r.at || r.at < m.ingestedAt) continue;
    const picked = titled(r, orgs);
    if (!picked) continue;
    const { org, n, title } = picked;
    if (!org.created || org.created >= m.ingestedAt) continue;
    const raw = norm(m.text.replace(/<!--[\s\S]*?(?:-->|$)/g, ' '));
    if (raw.split(/[。!?;\n]/).some((t) => t.includes(n) && reject(t))) continue;
    const locate = activityLocator(m.text);
    const turns = visibleActivityTurns(m.text, buildStage0({ content: m.text }).turns);
    const witnesses: Witness[] = [];
    for (const a of actions) {
      if (
        a.workspace !== workspace ||
        a.meeting !== m.id ||
        !a.key?.startsWith('mn.decision:') ||
        !a.statement?.trim() ||
        !a.quote?.trim() ||
        !a.created ||
        a.created < m.ingestedAt ||
        a.created > r.at ||
        !a.changed ||
        a.changed < a.created ||
        (r.actionVersions == null ? a.changed > r.at : !matchesAction(r, a))
      )
        continue;
      const quote = norm(a.quote),
        statement = norm(a.statement);
      if (!quote.includes(n) || !tokenized(quote).has(n) || reject(statement) || reject(quote)) continue;
      // Do not lend a decision about a different registered organization to the title.
      if (
        orgs.some(
          (o) =>
            o.workspace === workspace &&
            o.id !== org.id &&
            norm(o.name).length >= 2 &&
            (quote.includes(norm(o.name)) || statement.includes(norm(o.name))),
        )
      )
        continue;
      const hit = locate(a.quote, a.turns);
      if (!hit || reject(hit.context)) continue;
      const task = quote.replaceAll(n, ' ');
      if (
        ![...words.segment(statement.replaceAll(n, ' '))].some(
          (w) =>
            w.isWordLike && w.segment.length >= 2 && /\p{L}/u.test(w.segment) && task.includes(w.segment),
        )
      )
        continue;
      const other = turns
        .filter((t) => t.n !== hit.turn)
        .flatMap(speechParts)
        .flatMap((s) => norm(s).split(/[。!?;\n]/))
        .find(
          (s) =>
            s.includes(n) &&
            !s.includes(title) &&
            !reject(s) &&
            clean(s.replaceAll(n, '')).length >= 4 &&
            tokenized(s).has(n) &&
            distinct(s, quote),
        );
      if (!other) continue;
      witnesses.push({
        ...org,
        meeting: m.id,
        at: r.at,
        title,
        key: a.key,
        quote,
        statement,
        other,
        named: tokenized(statement).has(n),
      });
    }
    witnesses.sort((a, b) => Number(b.named) - Number(a.named) || a.key.localeCompare(b.key));
    if (witnesses.length) out.push(witnesses[0]);
  }
  return out;
}

export async function readRegisteredDecisions(
  db: SuggestDb,
  workspace: string,
  meetings: MeetingClue[],
  runs: Run[],
) {
  if (!workspace || runs.length < 2) return [];
  const { rows } = await db.query(
    `SELECT e.workspace_id::text AS workspace,e.id::text AS id,e.name,
 to_char(e.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created
 FROM kernel_registry_entries e WHERE e.workspace_id=$1 AND e.kind='entity' AND e.state='confirmed'
 AND e.role IN ('org','organization','company')
 AND NOT EXISTS (SELECT FROM kernel_registry_entries c WHERE c.workspace_id=$1 AND c.kind='entity' AND c.id<>e.id AND c.name_key=e.name_key)
 AND NOT EXISTS (SELECT FROM kernel_registry_aliases a WHERE a.workspace_id=$1 AND a.entry_id<>e.id AND a.alias_key=e.name_key)`,
    [workspace],
  );
  if (!rows.length) return [];
  const ids = runs.filter((r) => r.workspace === workspace && titled(r, rows)).map((r) => r.meeting);
  if (ids.length < 2) return [];
  const bodies = await db.query(
    `SELECT id,content FROM assets WHERE workspace_id=$1 AND id=ANY($2::text[])
 AND is_hidden IS NOT TRUE AND is_deleted IS NOT TRUE AND metadata->>'archived' IS DISTINCT FROM 'true'
 AND confidentiality IN ('public','internal')`,
    [workspace, ids],
  );
  const texts = new Map(bodies.rows.map((r) => [r.id, r.content]));
  return registeredDecisions(
    workspace,
    meetings.flatMap((m) => (texts.get(m.id) ? [{ ...m, text: texts.get(m.id) }] : [])),
    runs,
    rows,
    await readSeriesActivity(db, workspace, ids),
  );
}

export function pairedDecisions(
  rows: Witness[],
  policy: DeliveryPolicy,
  scopes: DeliveryScope[],
  families: ReadonlyMap<string, string>,
  permit: (m: string, n: string) => boolean,
) {
  const usable = rows.filter((a) => {
    const n = norm(a.name);
    if (a.workspace !== policy.workspace || !families.has(a.meeting) || !permit(a.meeting, a.name))
      return false;
    if (
      policy.reservations.some((r) => norm(r.name).includes(n) && (r.person || r.alias || norm(r.name) !== n))
    )
      return false;
    const target = scopes.find((s) => norm(s.name) === n);
    if (
      target &&
      (!target.deliveryOrigin ||
        target.parentId ||
        target.entityId ||
        target.ownerEntity ||
        scopes.some((c) => c.parentId === target.id))
    )
      return false;
    return true;
  });
  return usable.filter((a) =>
    usable.some(
      (b) =>
        a.id === b.id &&
        norm(a.name) === norm(b.name) &&
        families.get(a.meeting) !== families.get(b.meeting) &&
        (a.named || b.named) &&
        a.key !== b.key &&
        clean(a.title) !== clean(b.title) &&
        distinct(a.quote, b.quote) &&
        distinct(a.statement, b.statement) &&
        distinct(a.other, b.other) &&
        distinct(a.other, b.quote) &&
        distinct(b.other, a.quote),
    ),
  );
}
