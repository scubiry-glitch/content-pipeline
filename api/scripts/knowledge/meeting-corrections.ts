import type { BusinessMeeting, BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import { meetingFamilies } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { stageStatements } from '../../src/modules/meeting-notes/scope/attribution.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';

type Correction = {
  workspace: string;
  meeting: string;
  at: string;
  kind: string;
  before: string;
  after: string;
};
type Input = {
  workspace: string;
  catalog: (BusinessScope & { workspace: string })[];
  docs: (BusinessMeeting & { workspace: string })[];
  refs: { meetingId: string; scopeId: string; kind: string }[];
  deny: ReadonlySet<string>;
};
// A replacement records both alternatives in the same transaction. An
// unrelated rejection/acceptance in the same meeting is not a correction.
export async function readCorrections(db: SuggestDb, ws: string, ids: string[]) {
  if (!ws || !ids.length) return [];
  const result = await db.query(
    `SELECT m.workspace_id::text AS workspace, m.meeting_id::text AS meeting, h.scope_kind AS kind,
 h.scope_id::text AS "before", m.scope_id::text AS "after",
 to_char(m.bound_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
 FROM mn_scope_members m JOIN mn_scope_suggestions h ON h.workspace_id=$1 AND h.meeting_id=m.meeting_id
 AND m.reason='suggestion-replaced:'||h.id::text AND h.state='rejected' AND h.decided_by=m.bound_by
 AND h.decided_at IS NOT NULL AND m.bound_at IS NOT NULL
 WHERE m.workspace_id=$1 AND m.meeting_id::text=ANY($2::text[]) AND h.scope_id<>m.scope_id
 AND NOT EXISTS (SELECT 1 FROM mn_scope_members old WHERE old.workspace_id=$1
 AND old.meeting_id=m.meeting_id AND old.scope_id=h.scope_id)`,
    [ws, ids],
  );
  return result.rows as Correction[];
}

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const tally = () => ({ win: 0, loss: 0, tie: 0 });
function eligible(input: Input, records: Correction[]) {
  const ws = input.workspace;
  if (!ws) throw Error('workspace required');
  const visible = input.docs.filter((d) => d.workspace === ws);
  const family = meetingFamilies(
    visible,
    new Map(visible.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const active = input.catalog.filter((s) => s.workspace === ws && s.status === 'active');
  return records.flatMap((r) => {
    const kind = r.kind;
    if (
      r.workspace !== ws ||
      !['client', 'project'].includes(kind) ||
      !r.at ||
      r.before === r.after ||
      input.deny.has(r.meeting + ':' + r.after)
    )
      return [];
    const d = visible.find((x) => x.id === r.meeting);
    const bound = (id: string) =>
      input.refs.some((x) => x.meetingId === r.meeting && x.scopeId === id && x.kind === kind);
    const find = (id: string) => active.find((s) => s.id === id && s.kind === kind);
    const old = find(r.before),
      target = find(r.after);
    if (!d || !old || !target || bound(r.before) || !bound(r.after)) return [];
    return [{ ...r, d, old, target, family: family.get(r.meeting)! }];
  });
}
export function studyCorrections(input: Input, records: Correction[]) {
  const valid = eligible(input, records);
  function examine(kind: string) {
    const pairs = valid.filter((r) => r.kind === kind);
    const measures = { mentions: tally(), goal: tally(), action: tally() };
    const prior = { correct: 0, different: 0, ambiguous: 0, none: 0 };
    let neither = 0;
    for (const p of pairs) {
      const body = norm(p.d.text),
        goals = p.d.goals.map(norm);
      const tasks = p.d.nodes.flatMap((n) =>
        n.originalAction && n.quote && n.sourceText ? [norm(n.sourceText)] : [],
      );
      // Intentionally optimistic lexical baseline. Both alternatives and current
      // aliases are given. No decisions or scores flow to the routing path.
      const score = (s: BusinessScope) => {
        const names = [s.name, ...(s.aliases ?? [])].map(norm).filter((n) => n.length >= 2);
        const present = (texts: string[]) => Number(names.some((n) => texts.some((t) => t.includes(n))));
        return {
          mentions: Math.max(0, ...names.map((n) => body.split(n).length - 1)),
          goal: present(goals),
          action: present(tasks),
        };
      };
      const left = score(p.target),
        right = score(p.old);
      if (!left.mentions && !right.mentions) neither++;
      for (const key of ['mentions', 'goal', 'action'] as const) {
        const diff = left[key] - right[key];
        measures[key][diff > 0 ? 'win' : diff < 0 ? 'loss' : 'tie']++;
      }
      const previous = new Set(
        pairs
          .filter((t) => t.family !== p.family && t.at < p.at && t.before === p.before)
          .map((t) => t.after),
      );
      if (!previous.size) prior.none++;
      else if (previous.size > 1) prior.ambiguous++;
      else prior[previous.has(p.after) ? 'correct' : 'different']++;
    }
    return {
      count: pairs.length,
      families: new Set(pairs.map((p) => p.family)).size,
      neither,
      ...measures,
      prior,
    };
  }
  return { project: examine('project'), client: examine('client') };
}

type Choice = { 类型: string; A: string[]; B: string[]; 目标: string; 证据: [number, string][] };
const summary = () => ({ correct: 0, different: 0, unstable: 0, abstain: 0, invalid: 0, empty: 0 });
export async function blindCorrections(
  input: Input,
  records: Correction[],
  judge: (cases: Choice[]) => Promise<string[]>,
) {
  const result = { client: summary(), project: summary() };
  const prompts: Choice[] = [];
  const tests = eligible(input, records).flatMap((p) => {
    const stats = p.kind === 'client' ? result.client : result.project;
    const names = (s: BusinessScope) =>
      [s.name, ...(s.aliases ?? [])].filter((n) => norm(n).length >= 2).slice(0, 5);
    const A = names(p.target),
      B = names(p.old);
    const terms = [...A, ...B].map(norm);
    const hit = (s: string) => terms.some((n) => norm(s).includes(n));
    const raw = norm(p.d.text);
    const actions = p.d.nodes.flatMap((n) =>
      n.originalAction && n.sourceText && n.quote && raw.includes(norm(n.quote)) ? [n.quote] : [],
    );
    const speech = stageStatements(p.d);
    // Evidence order is determined by the meeting, independently of label order.
    const lines = [
      ...new Set([...actions.filter(hit), ...speech.filter(hit).slice(0, 5), ...actions, ...speech]),
    ].slice(0, 9);
    if (!lines.length) {
      stats.empty++;
      return [];
    }
    const 证据 = lines.map((s, i): [number, string] => [i + 1, s.slice(0, 96)]);
    const common = {
      类型: p.kind === 'client' ? '相关方' : '项目',
      目标: p.d.goals.join('。').slice(0, 140),
      证据,
    };
    const start = prompts.length;
    prompts.push({ ...common, A, B }, { ...common, A: B, B: A });
    return [{ stats, start, lines: lines.length }];
  });
  const answers = prompts.length ? await judge(prompts) : [];
  if (answers.length !== prompts.length) throw Error('correction count mismatch');
  for (const { stats, start, lines } of tests) {
    const [l, r] = answers.slice(start, start + 2);
    const ok = (s: string) => s === '0' || (/^[AB][1-9]$/.test(s) && Number(s[1]) <= lines);
    if (!ok(l) || !ok(r)) stats.invalid++;
    else if (l === '0' && r === '0') stats.abstain++;
    else if (l === '0' || r === '0' || l[0] === r[0]) stats.unstable++;
    else stats[l[0] === 'A' ? 'correct' : 'different']++;
  }
  return result;
}
