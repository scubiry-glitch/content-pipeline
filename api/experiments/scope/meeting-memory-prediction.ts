import { directHistory } from './meeting-relation-history.js';
import type { RelationVersion } from '../../src/modules/meeting-notes/runs/staged/relationVersion.js';
import type { EvolutionInput } from '../../scripts/knowledge/scope/evolutionGraph.js';
import { businessMemory, type LocalEncoder } from './models/businessMemory.js';
import type { LanguageInput } from '../../src/modules/meeting-notes/scope/projectLanguage.js';
import { recordFor } from './meeting-memory-trial.js';
import { transcriptMentions } from '../../scripts/knowledge/meeting-project-recall.js';
import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';

export type Reading = { current: string[]; sources: string[][] };
type Reader = (cases: Reading[]) => Promise<string[]>;

// A neutral context scores zero. One exceptional phrase can dominate the
// sum, so report whether the same source wins in both ranges as well.
export function selectEvidence(text: string, n: number) {
  const scores: unknown = JSON.parse(text);
  if (
    !Array.isArray(scores) ||
    scores.length !== n ||
    !scores.every(
      (r) => Array.isArray(r) && r.length === 2 && r.every(Number.isFinite) && Number.isFinite(r[0] + r[1]),
    )
  )
    throw Error('invalid memory evidence');
  function winner(values: number[]) {
    const high = Math.max(0, ...values);
    return high > 0 && values.indexOf(high) === values.lastIndexOf(high) ? values.indexOf(high) : undefined;
  }
  const best = winner(scores.map(([a, b]) => a + b));
  const stable =
    best !== undefined && [0, 1].every((i) => winner(scores.map((p) => p[i])) === best) ? best : undefined;
  return { best, stable };
}
const counts = () => ({ hit: 0, conflict: 0, unknown: 0, abstain: 0 });
type Outcome = keyof ReturnType<typeof counts>;
function outcome(actual?: string, truth?: string): Outcome {
  return !actual ? 'abstain' : !truth ? 'unknown' : actual === truth ? 'hit' : 'conflict';
}

export async function predictionStudy(
  input: LanguageInput,
  base: Record<'first' | 'back', Proposal[]>,
  encode: LocalEncoder,
  triggered: ReadonlySet<string>,
  reader: Reader,
  observed?: Pick<EvolutionInput, 'nodes' | 'edges'> & { versions?: RelationVersion[] },
) {
  const docs = new Map(input.docs.filter((d) => d.workspace === input.workspace).map((d) => [d.id, d]));
  // Retrieval sees neither the directory nor the time when a project was assigned.
  // Only reuse the text vectors for the later, feedback-batch isolated evaluation.
  const cache = new Map<string, number[][]>();
  const blind = { ...input, catalog: [], refs: [], deny: new Set<string>() };
  const search = await businessMemory(
    blind,
    async (texts) => {
      const chunks = await encode(texts);
      texts.forEach((text, i) => cache.set(text, chunks[i]));
      return chunks;
    },
    triggered,
  );
  const requests: Reading[] = [];
  function prepare(first: boolean) {
    const records = new Map([...docs].map(([id, d]) => [id, recordFor(blind, d, first)]));
    return search(first, false, true).map(({ meeting, links }) => {
      const target = records.get(meeting)!;
      const candidates = links.shortlist
        .map((id) => {
          const end = blind.finished.get(id);
          // A source transcript may be visible before its first extraction.
          const record =
            first && end && end >= docs.get(meeting)!.when
              ? recordFor(blind, docs.get(id)!, true, docs.get(meeting)!.when)
              : records.get(id)!;
          return { id, record };
        })
        .filter((c) => c.record.lines.length);
      const request =
        candidates.length && target.lines.length
          ? requests.push({ current: target.lines, sources: candidates.map((c) => c.record.lines) }) - 1
          : undefined;
      return { meeting, request, candidates, nearest: links.nearest, pool: links.pool, stage: target.stage };
    });
  }
  const early = prepare(true),
    late = prepare(false);
  const responses = requests.length ? await reader(requests) : [];
  if (responses.length !== requests.length) throw Error('incomplete predictions');
  const freeze = (rows: typeof early) =>
    rows.map((r) => {
      const selected =
        r.request === undefined ? undefined : selectEvidence(responses[r.request], r.candidates.length);
      const pick = (i?: number) => (i === undefined ? undefined : r.candidates[i].id);
      return { ...r, best: pick(selected?.best), stable: pick(selected?.stable) };
    });
  const initial = freeze(early),
    refreshed = freeze(late);
  const validated = await businessMemory(
    input,
    async (texts) =>
      texts.map((t) => {
        const chunks = cache.get(t);
        if (!chunks) throw Error('missing evidence');
        return chunks;
      }),
    triggered,
  );
  const assignments = (first: boolean) =>
    new Map(validated(first, true, true, 'pool').map((r) => [r.meeting, r.project.assignments!]));
  const earlier = assignments(true),
    later = assignments(false);
  const grade = { ...input, roots: new Set<string>() };
  const start = freezeStack(grade, [{ name: 'base', rows: base.first }], true);
  const end = freezeStack(grade, [{ name: 'base', rows: base.back }], false);
  const mentions = transcriptMentions(input);
  const labels = new Map<string, Set<string>>();
  for (const r of start.refs) {
    if (r.kind !== 'project' || !docs.has(r.meetingId)) continue;
    const values = labels.get(r.meetingId) ?? new Set<string>();
    values.add(r.scopeId);
    labels.set(r.meetingId, values);
  }
  const single = (id: string) => {
    const values = labels.get(id);
    return values?.size === 1 ? [...values][0] : undefined;
  };
  const truthFor = (id: string) => {
    const truth = single(id),
      scope = truth ? start.active.get(truth) : undefined;
    const unnamed = !!scope && input.finished.has(id) && !mentions(id, scope);
    const beforeCatalog =
      unnamed && !start.kept.has(id) && (!scope!.createdAt || scope!.createdAt >= docs.get(id)!.when);
    return { truth, unnamed, beforeCatalog };
  };
  const targets = new Map([...docs.keys()].map((id) => [id, truthFor(id)]));
  // Cross-meeting relations are a second, retrospective check. Restrict to
  // direct decisions and delivery updates with traceable transcript evidence.
  const history = observed
    ? directHistory(
        { ...observed, workspace: input.workspace, docs: input.docs, runs: input.finished },
        observed.versions ?? [],
      )
    : undefined;
  function followUps(first: boolean) {
    const result = new Map<string, Set<string>>();
    for (const e of (first ? history?.first : history?.back) ?? []) {
      const sources = result.get(e.meeting) ?? new Set<string>();
      sources.add(e.prior);
      result.set(e.meeting, sources);
    }
    return result;
  }
  const arrived = followUps(true),
    current = followUps(false);
  function evaluate(rows: typeof initial, first: boolean) {
    const frame = first ? start : end,
      available = first ? earlier : later;
    const scored = rows.map((r) => {
      const { truth, unnamed, beforeCatalog } = targets.get(r.meeting)!;
      const match = (id: string) => !!truth && single(id) === truth;
      function link(id?: string): Outcome {
        if (!id) return 'abstain';
        const actual = single(id);
        return actual ? outcome(actual, truth) : 'unknown';
      }
      const project = (id?: string) => (id ? available.get(r.meeting)?.get(id) : undefined);
      const picked = project(r.stable);
      const past = (first ? arrived : current).get(r.meeting);
      const followUp = {
        available: !!past?.size,
        same: !!past && [...past].some(match),
        different: !!past && [...past].some((id) => link(id) === 'conflict'),
        top: r.candidates.some((c) => !!past?.has(c.id)),
        nearest: !!r.nearest && !!past?.has(r.nearest),
        best: !!r.best && !!past?.has(r.best),
        stable: !!r.stable && !!past?.has(r.stable),
      };
      return {
        followUp,
        blank: !frame.kept.has(r.meeting),
        unnamed,
        beforeCatalog,
        truth,
        stage: r.stage,
        read: r.request !== undefined,
        pool: r.pool.some(match),
        top: r.candidates.some((c) => match(c.id)),
        sourceStage: r.candidates.some((c) => c.id === r.stable && c.record.stage),
        nearest: link(r.nearest),
        best: link(r.best),
        stable: link(r.stable),
        transfer: outcome(picked, truth),
        nearestTransfer: outcome(project(r.nearest), truth),
        bestTransfer: outcome(project(r.best), truth),
      };
    });
    function score(items: typeof scored) {
      const out = {
        total: items.length,
        read: 0,
        stage: 0,
        sourceStage: 0,
        pool: 0,
        top: 0,
        distinct: 0,
        followUp: { available: 0, same: 0, different: 0, top: 0, nearest: 0, best: 0, stable: 0 },
        nearest: counts(),
        best: counts(),
        stable: counts(),
        nearestTransfer: counts(),
        bestTransfer: counts(),
        transfer: counts(),
        won: 0,
        lost: 0,
      };
      const hits = new Set<string>();
      for (const r of items) {
        for (const k of Object.keys(r.followUp) as (keyof typeof r.followUp)[])
          if (r.followUp[k]) out.followUp[k]++;
        for (const k of ['read', 'stage', 'sourceStage', 'pool', 'top'] as const) if (r[k]) out[k]++;
        for (const k of ['nearest', 'best', 'stable', 'nearestTransfer', 'bestTransfer', 'transfer'] as const)
          out[k][r[k]]++;
        if (r.stable === 'hit' && r.truth) hits.add(r.truth);
        if (r.best === 'hit' && r.nearest !== 'hit') out.won++;
        if (r.best !== 'hit' && r.nearest === 'hit') out.lost++;
      }
      out.distinct = hits.size;
      return out;
    }
    const blank = scored.filter((r) => r.blank);
    return {
      all: score(scored),
      blank: score(blank),
      unnamed: score(blank.filter((r) => r.unnamed)),
      beforeCatalog: score(scored.filter((r) => r.beforeCatalog)),
      remaining: score(blank.filter((r) => r.beforeCatalog)),
    };
  }
  return {
    calls: requests.length,
    first: evaluate(initial, true),
    delayed: evaluate(initial, false),
    back: evaluate(refreshed, false),
    baseline: { first: start.score(start.kept), back: end.score(end.kept) },
  };
}
