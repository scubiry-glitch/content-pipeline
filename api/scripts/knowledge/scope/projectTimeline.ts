import type { SuggestDb } from '../../../src/modules/meeting-notes/scope/suggestRepository.js';
import type { indexDefinitions } from './projectDefinitions.js';
import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { stageStatements } from './attribution.js';

type Index = Awaited<ReturnType<typeof indexDefinitions>>;
type Row = Index['cards']['rows'][number];
type Point = NonNullable<ReturnType<Index['data']['get']>>['actions'][number];
type Doc = BusinessMeeting & { workspace: string };
type Catalog = BusinessScope & { createdAt?: string };
type Dates = { days: Map<string, string>; due: Map<string, string> };
type Case = { 前次: { 行动: string; 原话: string }; 后次: { 行动: string; 原话: string } };
type Link = {
  other: string;
  family: string;
  prior: boolean;
  scope?: string;
  current: string;
  source: string;
  statement: number;
  otherStatement: number;
  owner: boolean;
  changed: boolean;
  onTime: boolean;
  handover: boolean;
  phase: string;
  goal: boolean;
};
export type Sequence = {
  meeting: string;
  named: string[];
  links: Link[];
  proposed?: string;
  accepted?: string;
  bracket?: string;
  conflict: boolean;
};

// v_mn_meeting may supply the creation timestamp when event time is missing.
// Only explicit event dates are suitable for reconstructing the business order.
export async function readTimelineDates(db: SuggestDb, ws: string, ids: string[]): Promise<Dates> {
  const days = new Map<string, string>(),
    due = new Map<string, string>();
  if (!ws || !ids.length) return { days, due };
  const docs = await db.query(
    `SELECT a.id,to_char(coalesce(mn_try_timestamptz(a.metadata->>'occurred_at'),
  mn_try_timestamptz(a.metadata->>'meeting_date')) AT TIME ZONE 'UTC','YYYY-MM-DD') AS day
 FROM assets a WHERE a.workspace_id=$1 AND a.id=ANY($2::text[]) AND a.is_deleted IS NOT TRUE
 AND a.is_hidden IS NOT TRUE AND a.confidentiality IN ('internal','public') AND a.metadata->>'archived' IS DISTINCT FROM 'true'`,
    [ws, ids],
  );
  for (const r of docs.rows) if (r.day) days.set(r.id, r.day);
  const deadlines = await db.query(
    `SELECT meeting_id::text AS meeting,id::text AS id,to_char(due_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS day
 FROM mn_commitments WHERE workspace_id=$1 AND meeting_id::text=ANY($2::text[])
 AND due_at IS NOT NULL AND retracted_at IS NULL AND node_status='active' AND confidentiality IN ('internal','public')`,
    [ws, ids],
  );
  for (const r of deadlines.rows) if (days.has(r.meeting) && r.day) due.set('mn.commitment:' + r.id, r.day);
  return { days, due };
}
const norm = (v: string) => v.normalize('NFKC').trim().toLowerCase();
const millis = (s: string) => Date.parse(s + 'T00:00:00Z');
const unique = <T>(xs: T[]) => [...new Set(xs)];
// Only versions already observable at the query time may veto an identity.
export function projectSources(rows: Row[], q: Row, first: boolean, deny: ReadonlySet<string>) {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    if (q.family === r.family || (first && r.when >= q.when)) continue;
    const group = groups.get(r.family) ?? [];
    group.push(r);
    groups.set(r.family, group);
  }
  const trusted = new Map<string, string>();
  for (const group of groups.values()) {
    const scopes = unique(group.flatMap((r) => r.anchor ?? []));
    const [scope] = scopes;
    if (
      scopes.length !== 1 ||
      group.some(
        (r) => r.blocked.has(scope) || deny.has(r.id + ':' + scope) || r.explicit.some((id) => id !== scope),
      )
    )
      continue;
    for (const r of group) if (r.anchor === scope) trusted.set(r.id, scope);
  }
  return trusted;
}
export async function projectTimeline(
  ws: string,
  index: Index,
  docs: Doc[],
  catalog: Catalog[],
  dates: Dates,
  deny: ReadonlySet<string>,
  sample: ReadonlySet<string>,
  judge: (cases: Case[]) => Promise<string[]>,
) {
  const { cards, data, similarity } = index;
  if (!ws || cards.workspace !== ws) throw Error('timeline workspace mismatch');
  const directory = new Map(
    catalog.filter((s) => s.kind === 'project' && s.status === 'active').map((s) => [s.id, s]),
  );
  const mask = unique(
    catalog
      .flatMap((s) => [s.name, ...(s.aliases ?? [])])
      .map(norm)
      .filter((n) => n.length >= 2),
  ).sort((a, b) => b.length - a.length);
  const speech = new Map(
    docs
      .filter((m) => m.workspace === ws && m.when && m.text.trim())
      .map((d) => [d.id, stageStatements(d).map((t) => mask.reduce((s, n) => s.replaceAll(n, ' '), t))]),
  );
  const eligible = cards.rows.filter(
    (r) => speech.has(r.id) && dates.days.has(r.id) && Number.isFinite(millis(dates.days.get(r.id)!)),
  );
  const day = (r: Row) => dates.days.get(r.id)!;
  const sourceOf = (point: Point, word: string) => {
    const text = speech.get(point.meeting)?.[point.statement] ?? '';
    const pos = text.indexOf(word);
    if (pos < 0) return '';
    return text.slice(Math.max(0, pos - 64), pos + word.length + 94);
  };
  const requests: Case[] = [];
  const seen = new Map<string, number>();
  const empty = (q: Row): Sequence => ({ meeting: q.id, named: q.named, links: [], conflict: false });
  function prepare(q: Row, first: boolean) {
    const row = empty(q);
    if (!eligible.includes(q)) return { row, pending: [] };
    const current = data.get(q.id)!;
    const sources = projectSources(cards.rows, q, first, deny);
    const options = eligible.flatMap((r) => {
      if (r.family === q.family || day(q) === day(r) || (first && (r.when >= q.when || day(r) >= day(q))))
        return [];
      const prior = day(r) < day(q);
      const other = data.get(r.id)!;
      const focus = Math.max(0, ...current.goal.flatMap((a) => other.goal.map((b) => similarity(a, b))));
      const matches = current.actions.flatMap((a) =>
        other.actions.flatMap((b) => {
          const shared = a.terms.filter((t) => b.terms.includes(t)).sort((x, y) => y.length - x.length);
          const [word] = shared;
          if (!word || a.text === b.text || a.text.length > 230 || b.text.length > 230) return [];
          const owner = !!a.actor && a.actor === b.actor,
            changed = !!a.actor && !!b.actor && a.actor !== b.actor;
          const independent = shared.some((t) => !word.includes(t) && !t.includes(word));
          if (!independent && word.length < 3 && !owner) return [];
          const [early, late] = prior ? [b, a] : [a, b];
          const due = dates.due.get(early.key);
          const onTime =
            !!due &&
            due >= dates.days.get(early.meeting)! &&
            Math.abs(millis(due) - millis(dates.days.get(late.meeting)!)) <= 3 * 86400000;
          const score = similarity(a, b);
          if (score <= 0 || (!independent && !owner && !onTime)) return [];
          const prev = sourceOf(early, word),
            next = sourceOf(late, word);
          if (!prev || !next || prev === next) return [];
          const input: Case = {
            前次: { 行动: early.text, 原话: prev },
            后次: { 行动: late.text, 原话: next },
          };
          return [{ a, b, r, prior, input, score, focus, owner, changed, onTime, independent }];
        }),
      );
      const best = matches.sort((a, b) => b.score - a.score)[0];
      return best ? [best] : [];
    });
    const pending: { link: Link; slot: number }[] = [];
    for (const prior of [true, false]) {
      const segment = options.filter((t) => t.prior === prior);
      const ranked = segment.sort((a, b) => b.score + b.focus - (a.score + a.focus));
      const peak = Math.max(0, ...ranked.map((x) => x.focus));
      const families = new Set<string>();
      for (const item of ranked) {
        if (families.has(item.r.family)) continue;
        const { r, a, b, owner, changed, onTime, input } = item;
        const goal = item.focus > 0 && item.focus === peak;
        if (!owner && !onTime && !goal) continue;
        families.add(r.family);
        const id = sources.get(r.id),
          scope = id ? directory.get(id) : undefined;
        const allowed =
          id &&
          scope &&
          (!first || (scope.createdAt && scope.createdAt < q.when)) &&
          !q.blocked.has(id) &&
          !r.blocked.has(id) &&
          !deny.has(q.id + ':' + id) &&
          !deny.has(r.id + ':' + id);
        const signature = JSON.stringify(input);
        if (!seen.has(signature)) seen.set(signature, requests.push(input) - 1);
        pending.push({
          slot: seen.get(signature)!,
          link: {
            other: r.id,
            family: r.family,
            prior,
            scope: allowed ? id : undefined,
            current: a.key,
            source: b.key,
            statement: a.statement,
            otherStatement: b.statement,
            owner,
            changed,
            onTime,
            goal,
            handover: false,
            phase: '',
          },
        });
        if (families.size === 2) break;
      }
    }
    return { row, pending };
  }
  const queries = cards.rows.filter((r) => sample.has(r.id));
  const first = queries.map((q) => prepare(q, true)),
    back = queries.map((q) => prepare(q, false));
  const answers = requests.length ? await judge(requests) : [];
  if (answers.length !== requests.length) throw Error('milestone count');
  function decide({ row, pending }: ReturnType<typeof prepare>, i: number) {
    for (const { link, slot } of pending) {
      const phase = answers[slot];
      link.phase = ['P', 'H', 'R'].includes(phase) ? phase : 'N';
      link.handover =
        phase === 'H' &&
        link.changed &&
        /接手|移交|接替|交接|转交|交由|改由|转由|换人|接管/.test(requests[slot].后次.原话);
      row.links.push(link);
    }
    const valid = row.links.filter((l) => l.scope && ((l.phase === 'P' && !l.changed) || l.handover));
    const labels = unique(valid.map((l) => l.scope!));
    const scope = labels[0];
    row.conflict = labels.length > 1 || (!!scope && queries[i].explicit.some((s) => s !== scope));
    if (!scope || row.conflict) return row;
    row.proposed = scope;
    const bracket = valid.some(
      (l) =>
        l.prior &&
        valid.some(
          (r) =>
            !r.prior &&
            l.current === r.current &&
            l.family !== r.family &&
            (l.owner || r.owner || l.handover || r.handover),
        ),
    );
    if (bracket) row.bracket = scope;
    if (valid.some((l) => l.onTime && (l.owner || l.handover) && l.goal) || bracket) row.accepted = scope;
    return row;
  }
  return { first: first.map(decide), back: back.map(decide), checks: requests.length };
}
