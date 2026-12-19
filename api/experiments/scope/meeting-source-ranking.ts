import type { EvolutionInput } from '../../scripts/knowledge/scope/evolutionGraph.js';
import {
  activityLocator,
  visibleActivityTurns,
} from '../../src/modules/meeting-notes/scope/activityTurns.js';
import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import {
  stagePartyDirectory,
  type PartyRegistry,
} from '../../src/modules/meeting-notes/scope/classificationIdentity.js';
import { eligibleSubject } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { veto } from '../../src/modules/meeting-notes/scope/projectProof.js';
import { uniqueRuns, type Study } from '../../scripts/knowledge/meeting-action-control.js';
import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';
import type { Sample } from '../../scripts/knowledge/meeting-witness-transfer.js';

export type RegistryInput = { registry?: PartyRegistry };
type Input = Study & RegistryInput & Partial<Pick<Sample, 'facts' | 'endpoints'>>;
type Doc = EvolutionInput['docs'][number];
type Reference = { meeting: string; prior: string };
type Feedback = Pick<Parameters<typeof freezeStack>[0], 'refs' | 'deny'>;
type Claim = { quote: string; turn: number };
type Speech = (Claim & { meeting: string })[];
type Party = {
  label: string;
  turn: number;
  name: string;
  quote: string;
  entity: string;
  kind: 'client' | 'project';
};
type Source = { doc: Doc; lines: string[]; terms: Set<string> };
type Match = { id: string; score: number; turns: Set<number> };
type Result = { full: Match[]; masked: Match[]; recent: string[]; prior: Set<string> };
const compact = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const valid = (d: Doc) =>
  d.day && Number.isFinite(Date.parse(d.day)) && new Date(d.day).toISOString().slice(0, 10) === d.day;
function grams(s: string) {
  return new Set(
    Array.from(s.matchAll(/(?=([\p{L}\p{N}]{3}))/gu), (m) => m[1]).filter((t) => /\p{L}/u.test(t)),
  );
}
function top(r: Match[]) {
  return r[0] && r[0].score !== r[1]?.score ? r[0] : undefined;
}

// Target facts are available at the end of its own analysis. Old transcripts
// must have arrived before target intake, even if their analysis is still pending.
function claimsFor(x: Input, d: Doc, r: Input['runs'][number]) {
  const claims: Claim[] = [],
    parties: Party[] = [];
  const names = new Set<string>();
  const locate = activityLocator(d.text);
  const ends = (x.endpoints ?? []).filter((e) => e.meetingId === d.id && e.workspaceId === x.workspace);
  for (const f of x.facts ?? []) {
    if (
      f.workspaceId !== x.workspace ||
      f.meetingId !== d.id ||
      !r.runId ||
      f.runId !== r.runId ||
      !f.createdAt ||
      f.createdAt < d.when ||
      f.createdAt > r.at ||
      !f.quote ||
      !f.object ||
      !f.predicate
    )
      continue;
    const hit = locate(f.quote, f.turns);
    if (!hit || veto.test(hit.context) || veto.test(f.quote)) continue;
    const quote = compact(f.quote);
    claims.push({ quote, turn: hit.turn });
    for (const e of ends) {
      if (
        !e.entity ||
        !e.name ||
        e.id !== f.id ||
        e.createdAt !== f.createdAt ||
        e.quote !== f.quote ||
        !Array.isArray(e.turns) ||
        !e.turns.includes(hit.turn) ||
        e.name !== f[e.side]
      )
        continue;
      const name = compact(e.name);
      if (!eligibleSubject(name, quote, quote)) continue;
      names.add(name);
      if (e.side !== 'subject' || !['company', 'organization', 'project'].includes(e.entityType)) continue;
      parties.push({
        label: e.name,
        turn: hit.turn,
        name,
        entity: e.entity,
        quote,
        kind: e.entityType === 'project' ? 'project' : 'client',
      });
    }
  }
  claims.sort((a, b) => a.turn - b.turn || a.quote.localeCompare(b.quote));
  return { claims, parties, names: [...names].sort((a, b) => b.length - a.length) };
}

// Each shared term contributes only once. Repeated quotations and repeated
// Stage claims on one turn must not manufacture independent corroboration.
function search(claims: Claim[], names: string[], pool: Source[]) {
  const terms = new Map<string, Claim>();
  for (const claim of claims) {
    let s = claim.quote;
    for (const n of names) s = s.replaceAll(n, '。');
    for (const g of grams(s)) if (!terms.has(g)) terms.set(g, claim);
  }
  const scores = new Map<Source, Map<number, number[]>>();
  const echoes = new Map<Claim, Map<Source, boolean>>();
  for (const [g, c] of terms) {
    const sources = pool.filter((p) => p.terms.has(g));
    const idf = Math.log((1 + pool.length) / (0.5 + sources.length));
    for (const p of sources) {
      if (!echoes.has(c)) echoes.set(c, new Map());
      const seen = echoes.get(c)!;
      if (!seen.has(p))
        seen.set(
          p,
          p.lines.some((l) => l.includes(c.quote)),
        );
      if (seen.get(p)) continue;
      const turns = scores.get(p) ?? new Map<number, number[]>();
      const values = turns.get(c.turn) ?? [];
      values.push(idf);
      turns.set(c.turn, values);
      scores.set(p, turns);
    }
  }
  const hits: Match[] = [];
  for (const [p, byTurn] of scores) {
    const turns = new Set<number>();
    let score = 0;
    for (const [t, weights] of byTurn) {
      if (weights.length < 2) continue;
      turns.add(t);
      score += Math.sqrt(weights.reduce((a, b) => a + b, 0));
    }
    if (score > 0) hits.push({ id: p.doc.id, turns, score: score / Math.sqrt(p.terms.size) });
  }
  return hits.sort((a, b) => b.score - a.score);
}
function assess(results: Map<string, Result>, edges: Reference[], mode: 'full' | 'masked') {
  const counts = { selected: 0, multi: 0, eligible: 0, top1: 0, top5: 0, recent: 0, unranked: 0 };
  for (const r of results.values()) {
    const hit = top(r[mode]);
    if (hit) counts.selected++;
    if (hit && hit.turns.size >= 2) counts.multi++;
  }
  for (const e of edges) {
    const r = results.get(e.meeting);
    if (!r?.prior.has(e.prior)) continue;
    counts.eligible++;
    if (r.recent.length === 1 && r.recent[0] === e.prior) counts.recent++;
    const order = r[mode];
    const hit = order.find((h) => h.id === e.prior);
    if (!hit) {
      counts.unranked++;
      continue;
    }
    if (top(order)?.id === e.prior) counts.top1++;
    if (order.filter((h) => h.score >= hit.score).length <= 5) counts.top5++;
  }
  return counts;
}

export function sourceRanking(x: Input, docs: Map<string, Doc>, early: Speech, late: Speech) {
  const sources: Source[] = [];
  for (const d of docs.values()) {
    if (!x.workspace || d.workspace !== x.workspace || !valid(d) || !d.text || !d.when) continue;
    const lines = visibleActivityTurns(d.text, buildStage0({ content: d.text }).turns)
      .map((t) => compact(t.text))
      .filter((s) => !veto.test(s));
    const terms = grams(lines.join('。'));
    if (terms.size) sources.push({ doc: d, lines, terms });
  }
  function predict(first: boolean) {
    const shortlist = new Map<string, Set<string>>();
    const runs = uniqueRuns(x, first);
    const results = new Map<string, Result>(),
      combined = new Map<string, Result>();
    const empty = {
      workspace: x.workspace,
      docs: [...docs.values()],
      catalog: x.catalog,
      roots: new Set<string>(),
      deny: new Set<string>(),
      refs: [],
    };
    const base = freezeStack(empty, [{ name: 'base', rows: x.base[first ? 'first' : 'back'] }], first);
    const picks: { meeting: string; scope: string; source: string }[] = [];
    const identity = {
      canonical: new Set<string>(),
      alias: new Set<string>(),
      stale: new Set<string>(),
      hierarchy: new Set<string>(),
      conflict: new Set<string>(),
      missing: new Set<string>(),
    };
    for (const { doc: d } of sources) {
      const r = runs.get(d.id);
      if (!r?.at || r.at < d.when || (first && !x.triggers.has(d.id))) continue;
      const { claims, names, parties } = claimsFor(x, d, r);
      const actionQuotes = (first ? early : late)
        .filter((a) => a.meeting === d.id)
        .map((a) => ({ turn: a.turn, quote: compact(a.quote) }));
      if (!claims.length && !actionQuotes.length) continue;
      const pool = sources.filter(
        (s) => s.doc.family !== d.family && s.doc.day < d.day && (!first || s.doc.when < d.when),
      );
      if (!pool.length) continue;
      const full = claims.length ? search(claims, [], pool) : [];
      const masked = names.length ? search(claims, names, pool) : full;
      // Facts keep the first vote for a shared term. Action quotes only add missing terms.
      const joint = actionQuotes.length ? search([...claims, ...actionQuotes], [], pool) : full;
      const last = pool.reduce((a, p) => (p.doc.day > a ? p.doc.day : a), '');
      const common = {
        recent: pool.filter((p) => p.doc.day === last).map((p) => p.doc.id),
        prior: new Set(pool.map((p) => p.doc.id)),
      };
      if (claims.length) results.set(d.id, { full, masked, ...common });
      combined.set(d.id, { full: joint, masked, ...common });
      // Do not arbitrarily break ties at the fifth position.
      const five = joint.slice(0, 5).filter((hit) => !joint[5] || hit.score > joint[5].score);
      shortlist.set(d.id, new Set(five.map((hit) => hit.id)));
      if (base.kept.has(d.id)) continue;
      const best = top(masked);
      if (!best || best.turns.size < 2) continue;
      const prior = pool.find((s) => s.doc.id === best.id)!;
      const resolve = stagePartyDirectory(x.workspace, x.catalog, x.registry, first ? d.when : undefined);
      for (const a of parties) {
        if (!best.turns.has(a.turn)) continue;
        if (parties.some((b) => a.name === b.name && (a.entity !== b.entity || a.kind !== b.kind))) continue;
        if (
          !prior.lines.some(
            (l) => !l.includes(a.quote) && !a.quote.includes(l) && eligibleSubject(a.name, l, l),
          )
        )
          continue;
        const match = resolve(a.kind, a.label, a.entity, d.id);
        if (a.kind === 'client') identity[match.state].add(d.id);
        if (match.state === 'canonical' || match.state === 'alias')
          picks.push({ meeting: d.id, scope: match.id, source: best.id });
      }
    }
    const frozen = freezeStack(empty, [{ name: 'direct', rows: picks }], first);
    const score = (edges: Reference[], feedback: Feedback) => {
      const rows: Proposal[] = picks.filter(
        (p) =>
          frozen.kept.get(p.meeting)?.some((k) => k.id === p.scope) &&
          !feedback.deny.has(p.source + ':' + p.scope) &&
          !feedback.deny.has(p.meeting + ':' + p.scope),
      );
      const grade = freezeStack({ ...empty, ...feedback }, [{ name: 'direct', rows }], first);
      return {
        targets: results.size,
        jointTargets: combined.size,
        joint: assess(combined, edges, 'full'),
        full: assess(results, edges, 'full'),
        masked: assess(results, edges, 'masked'),
        identity: Object.fromEntries(
          Object.entries(identity).map(([state, meetings]) => [state, meetings.size]),
        ),
        absentFromDirectory: identity.missing.size,
        direct: grade.score(grade.kept),
      };
    };
    return { shortlist, score };
  }
  const first = predict(true),
    back = predict(false);
  return { first, back };
}
