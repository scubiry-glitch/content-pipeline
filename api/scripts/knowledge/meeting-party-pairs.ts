import type { BusinessMeeting, BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
import { meetingFamilies } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { spokenDirectory } from '../../src/modules/meeting-notes/scope/spokenParties.js';
import { stageStatements } from '../../src/modules/meeting-notes/scope/attribution.js';
import {
  sourceLocator,
  type readActionAnchors,
} from '../../src/modules/meeting-notes/scope/actionSources.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';

type Review = { workspace: string; meeting: string; scope: string; yes: boolean; actor: boolean };
type Input = {
  workspace: string;
  docs: (BusinessMeeting & { workspace: string })[];
  catalog: (BusinessScope & { workspace: string; createdAt?: string })[];
  protectedNames: string[];
  anchors: Awaited<ReturnType<typeof readActionAnchors>>;
  refs: { meetingId: string; scopeId: string; kind: string }[];
  reviews: Review[] | (() => Promise<Review[]>);
  deny: ReadonlySet<string>;
  covered: { first: Set<string>; back: Set<string> };
};
type Prompt = { 目标: string; 行动: string; 原话: string[] };
type Judge = (cases: Prompt[]) => Promise<string[]>;
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const unique = <T>(xs: T[]) => [...new Set(xs)];
export async function partyDecisions(db: SuggestDb, ws: string, ids: string[]) {
  if (!ws || !ids.length) return [];
  const result = await db.query(
    `SELECT h.workspace_id::text AS workspace,h.meeting_id::text AS meeting,h.scope_id::text AS scope,
 h.state='accepted' AS yes,h.decided_by IS NOT NULL AS actor
 FROM mn_scope_suggestions h JOIN mn_scopes s ON s.workspace_id=$1 AND s.id=h.scope_id
 LEFT JOIN mn_scope_members m ON m.workspace_id=$1 AND m.meeting_id=h.meeting_id AND m.scope_id=h.scope_id
 AND m.reason IS DISTINCT FROM 'adr008:classification:v1'
 WHERE h.workspace_id=$1 AND h.meeting_id::text=ANY($2::text[]) AND s.kind='client' AND s.status='active'
 AND h.scope_kind='client' AND h.decided_at IS NOT NULL AND h.state IN ('accepted','rejected')
 AND (h.state='accepted')=(m.meeting_id IS NOT NULL)`,
    [ws, ids],
  );
  return result.rows as Review[];
}
type Case = {
  meeting: string;
  family: string;
  when: string;
  scope: string;
  formalHit: boolean;
  mentions: number;
  action: boolean;
  goal: boolean;
  prompt: number;
  role?: string;
};
function prepare({ workspace, docs, catalog, protectedNames, anchors }: Input) {
  if (!workspace) throw Error('workspace required');
  const orgs = catalog.filter((c) => c.workspace === workspace);
  const directory = spokenDirectory(orgs, protectedNames);
  const visible = docs.filter((d) => d.workspace === workspace);
  const families = meetingFamilies(
    visible,
    new Map(visible.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const batch: Prompt[] = [],
    index = new Map<string, number>();
  const first: Case[] = [],
    back: Case[] = [];
  const parties = directory.parties.filter((p) => p.s.status === 'active');
  const maskLabels = directory.labels.map((l) => l.n);
  // The catalog can veto ambiguous names in either phase. Undated aliases
  // never supply a match for the arrival simulation.
  const formal = spokenDirectory(
    orgs.map((s) => ({ ...s, aliases: [] })),
    protectedNames,
  );
  for (const d of visible) {
    const locate = sourceLocator(d.text);
    const statements = unique(stageStatements(d));
    const goals = norm(d.goals.join('。'));
    const jobs = d.nodes.flatMap((n) => {
      if (
        !n.originalAction ||
        !n.sourceText ||
        !n.quote ||
        !['mn.commitment', 'mn.decision'].includes(n.kind)
      )
        return [];
      const proof = locate(
        n.quote,
        anchors
          .filter((a) => a.workspace === workspace && a.meeting === d.id && a.key === n.key)
          .flatMap((a) => a.turns),
      );
      return proof ? [{ text: norm(n.sourceText), context: norm(proof.context) }] : [];
    });
    for (const p of parties) {
      const all = statements.filter((s) => p.locate(s));
      if (!all.length) continue;
      const record = (arrival: boolean) => {
        const old = formal.parties.find((f) => f.s.id === p.s.id);
        const match = (s: string) => {
          const hit = p.locate(s);
          return hit && (!arrival || (hit.name === norm(p.s.name) && old?.locate(s))) ? hit : undefined;
        };
        const lines = arrival ? all.filter((s) => match(s)) : all;
        if (!lines.length) return;
        const job = jobs.find((j) => match(j.text) && match(j.context));
        const mask = (text: string) => {
          let s = text;
          for (const n of maskLabels) if (s.includes(n)) s = s.replaceAll(n, '【其他】');
          return s;
        };
        const clipped = (s: string) => {
          const hit = match(s);
          if (!hit) return mask(s.slice(0, 68));
          return (
            mask(s.slice(Math.max(0, hit.pos - 44), hit.pos)) +
            '【目标】' +
            mask(s.slice(hit.pos + hit.name.length, hit.pos + hit.name.length + 56))
          );
        };
        const chosen = unique([lines[0], lines[Math.floor(lines.length / 2)], lines[lines.length - 1]]);
        const prompt = {
          目标: clipped(goals),
          行动: job ? clipped(job.text) : '',
          原话: chosen.map(clipped),
        };
        const key = JSON.stringify(prompt);
        if (!index.has(key)) index.set(key, batch.push(prompt) - 1);
        (arrival ? first : back).push({
          meeting: d.id,
          when: d.when,
          family: families.get(d.id)!,
          scope: p.s.id,
          formalHit: arrival || all.some((s) => p.locate(s)?.name === norm(p.s.name) && !!old?.locate(s)),
          mentions: lines.length,
          goal: !!match(goals),
          action: !!job,
          prompt: index.get(key)!,
        });
      };
      record(false);
      const created = orgs.find((s) => s.id === p.s.id)?.createdAt;
      if (created && created < d.when) record(true);
    }
  }
  return { first, back, batch, families, parties };
}
const votes = () => ({ win: 0, loss: 0, tie: 0 });
const counters = () => ({ pairs: 0, role: votes(), mentions: votes(), action: votes(), goal: votes() });
const counts = () => ({ accepted: 0, rejected: 0 });
function compare(a: Case, b: Case, out: ReturnType<typeof counters>) {
  out.pairs++;
  for (const k of ['role', 'mentions', 'action', 'goal'] as const) {
    const score = (row: Case) => (k === 'role' ? Number(!!row.role) : Number(row[k]));
    const diff = score(a) - score(b);
    out[k][diff > 0 ? 'win' : diff < 0 ? 'loss' : 'tie']++;
  }
}
async function audit(input: Input, visible: Case[], families: Map<string, string>) {
  const reviews = typeof input.reviews === 'function' ? await input.reviews() : input.reviews;
  const decisions = reviews.filter((r) => r.workspace === input.workspace && families.has(r.meeting));
  const groups = visible.flatMap((c) => {
    const rows = decisions.filter((r) => r.scope === c.scope && families.get(r.meeting) === c.family);
    const record = rows.find((r) => r.meeting === c.meeting);
    if (!record || rows.some((r) => r.yes !== record.yes)) return [];
    return [{ ...c, yes: record.yes, actor: record.actor }];
  });
  const tally = (rows: typeof groups) => {
    const reviewed = counts(),
      role = counts(),
      action = counts(),
      goal = counts();
    for (const c of rows) {
      const side = c.yes ? 'accepted' : 'rejected';
      reviewed[side]++;
      if (c.role) role[side]++;
      if (c.action) action[side]++;
      if (c.goal) goal[side]++;
    }
    return { reviewed, role, action, goal };
  };
  const positives = groups.filter((x) => x.yes),
    negatives = groups.filter((x) => !x.yes);
  const sameParty = counters(),
    equalExposure = counters(),
    sameMeeting = counters();
  const used = new Set<string>();
  for (const p of positives)
    for (const n of negatives) {
      if (p.scope === n.scope && p.family !== n.family) {
        const key = JSON.stringify([p.scope, p.family, n.family]);
        if (!used.has(key)) {
          used.add(key);
          compare(p, n, sameParty);
          if (p.mentions === n.mentions) compare(p, n, equalExposure);
        }
      }
      if (p.meeting === n.meeting && p.scope !== n.scope) {
        const key = JSON.stringify([p.family, p.scope, n.scope, 'same']);
        if (!used.has(key)) {
          used.add(key);
          compare(p, n, sameMeeting);
        }
      }
    }
  const byProject = {
    expected: 0,
    multiPartyCount: 0,
    sameRole: { same: 0, different: 0 },
    otherRole: { same: 0, different: 0 },
  };
  const ids = (kind: string, family: string) =>
    unique(
      input.refs
        .filter(
          (r) =>
            r.kind === kind &&
            families.get(r.meetingId) === family &&
            !input.deny.has(r.meetingId + ':' + r.scopeId),
        )
        .map((r) => r.scopeId),
    );
  const project = (c: Case) => {
    const set = ids('project', c.family);
    return set.length === 1 ? set[0] : undefined;
  };
  const labeled = visible.filter(
    (c) =>
      c.role &&
      !input.deny.has(c.meeting + ':' + c.scope) &&
      input.refs.some((r) => r.meetingId === c.meeting && r.kind === 'client' && r.scopeId === c.scope),
  );
  const independent = labeled.filter(
    (c, i) =>
      labeled.findIndex((r) => r.scope === c.scope && r.family === c.family) === i &&
      !labeled.some((r) => r.scope === c.scope && r.family === c.family && r.role !== c.role),
  );
  // Expected number of same-role, same-project pairs under a random
  // permutation of the inferred roles within each organization.
  const pairs = (n: number) => (n * (n - 1)) / 2;
  for (const id of unique(independent.map((c) => c.scope))) {
    const set = independent.filter((c) => c.scope === id && project(c));
    if (set.length < 2) continue;
    const assignments = set.map(project),
      roles = set.map((c) => c.role);
    const matching = (values: (string | undefined)[]) =>
      unique(values).reduce((n, k) => n + pairs(values.filter((v) => v === k).length), 0);
    if (unique(assignments).length > 1) byProject.multiPartyCount++;
    byProject.expected += (matching(assignments) * matching(roles)) / pairs(set.length);
  }
  for (const [i, c] of independent.entries())
    for (const p of independent.slice(i + 1)) {
      if (c.scope !== p.scope || !project(c) || !project(p)) continue;
      byProject[c.role === p.role ? 'sameRole' : 'otherRole'][
        project(c) === project(p) ? 'same' : 'different'
      ]++;
    }
  return {
    ...tally(groups),
    withActor: tally(groups.filter((c) => c.actor)),
    sameMeeting,
    equalExposure,
    sameParty,
    byProject,
  };
}
function evaluate(input: Input, rows: Case[], first: boolean) {
  const covered = first ? input.covered.first : input.covered.back;
  const allowed = rows.filter((c) => !input.deny.has(c.meeting + ':' + c.scope));
  const evidence = (c: Case) => !!c.role && c.action;
  const strong = (c: Case) =>
    evidence(c) &&
    allowed.some(
      (p) =>
        p.scope === c.scope &&
        p.family !== c.family &&
        p.role === c.role &&
        evidence(p) &&
        (!first || p.when < c.when),
    );
  const add = (matches: Case[]) => {
    const stats = { added: 0, hit: 0, different: 0, unknown: 0, mixed: 0 };
    for (const id of unique(matches.map((c) => c.meeting))) {
      if (covered.has(id)) continue;
      const choices = matches.filter((c) => c.meeting === id).map((c) => c.scope);
      const labels = input.refs
        .filter((r) => r.meetingId === id && r.kind === 'client' && !input.deny.has(id + ':' + r.scopeId))
        .map((r) => r.scopeId);
      stats.added++;
      const hits = choices.filter((c) => labels.includes(c)).length;
      if (!labels.length) stats.unknown++;
      else if (hits === choices.length) stats.hit++;
      else if (hits) stats.mixed++;
      else stats.different++;
    }
    return stats;
  };
  return {
    baseline: covered.size,
    mentions: add(allowed),
    role: add(allowed.filter((c) => c.role)),
    action: add(allowed.filter(evidence)),
    supported: add(allowed.filter(strong)),
  };
}
// Counterfactual diagnostic only. Every eligible project reference gets
// perfect recall, even when its name never appears in the meeting.
function opportunity(
  input: Input,
  first: Case[],
  back: Case[],
  parties: ReturnType<typeof spokenDirectory>['parties'],
) {
  const counts = {
    none: 0,
    ambiguous: 0,
    absent: 0,
    alias: 0,
    later: 0,
    now: 0,
    anyReference: 0,
    first: 0,
    back: 0,
  };
  const active = input.catalog.filter((s) => s.workspace === input.workspace && s.status === 'active');
  const safe = new Set(parties.map((p) => p.s.id));
  for (const d of input.docs.filter((d) => d.workspace === input.workspace)) {
    const refs = input.refs.filter((r) => r.meetingId === d.id && !input.deny.has(d.id + ':' + r.scopeId));
    const known = active.filter((s) => refs.some((r) => r.kind === s.kind && r.scopeId === s.id));
    const projects = known.filter((s) => s.kind === 'project');
    const clients = new Set(known.filter((s) => s.kind === 'client').map((s) => s.id));
    const matched = (c: Case) => c.meeting === d.id && clients.has(c.scope);
    const current = back.filter(matched);
    const early = first.some(matched);
    if (!clients.size) counts.none++;
    else if (![...clients].some((id) => safe.has(id))) counts.ambiguous++;
    else if (!current.length) counts.absent++;
    else if (early) counts.now++;
    else if (current.some((c) => c.formalHit)) counts.later++;
    else counts.alias++;
    if (projects.length || clients.size) counts.anyReference++;
    if (early || projects.some((s) => s.createdAt && s.createdAt < d.when)) counts.first++;
    if (current.length || projects.length) counts.back++;
  }
  return counts;
}
export async function studyParties(input: Input, judge: Judge) {
  const { first, back, batch, families, parties } = prepare(input);
  const output = batch.length ? await judge(batch) : [];
  if (output.length !== batch.length) throw Error('party role count mismatch');
  for (const c of [...first, ...back]) if (/^[ABCD]$/.test(output[c.prompt])) c.role = output[c.prompt];
  return {
    total: families.size,
    prompts: batch.length,
    invalid: output.filter((s) => !/^[ABCDN]$/.test(s)).length,
    opportunity: opportunity(input, first, back, parties),
    audit: await audit(input, back, families),
    first: evaluate(input, first, true),
    back: evaluate(input, back, false),
  };
}
