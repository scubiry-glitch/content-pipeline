import { sharedWorkStudy } from './meeting-shared-work.js';
import { L2_RELS } from '../../src/modules/meeting-notes/runs/staged/prompts/align.js';
import { KIND_SPECS, RECALL_KINDS } from '../../src/modules/meeting-notes/runs/staged/stage2Recall.js';
import {
  evolutionFamilies,
  evolutionGraph,
  type EvolutionInput,
  type EvolutionPath,
} from '../../src/modules/meeting-notes/scope/evolutionGraph.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { sourceActions, type WorkDoc } from '../../src/modules/meeting-notes/scope/stageWork.js';
import {
  sourceLocator,
  type readActionAnchors,
} from '../../src/modules/meeting-notes/scope/actionSources.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

export async function readEvolution(db: SuggestDb, ws: string, ids: string[], logic = false) {
  const nodes: EvolutionInput['nodes'] = [],
    edges: EvolutionInput['edges'] = [];
  if (!ws || !ids.length) return { nodes, edges };
  for (const kind of RECALL_KINDS) {
    const spec = KIND_SPECS[kind];
    // The latest re-raise may be the target itself. Preserve the question's original owner.
    const owner = kind === 'question' ? 'n.first_raised_meeting_id' : spec.meetingId;
    const details = logic && kind !== 'judgment' && kind !== 'counterfactual'
      ? `CASE WHEN n.source='staged' THEN ${spec.text} END AS text,
         n.anchor_turns AS turns, (${spec.open}) AS live,`
      : '';
    const { rows } = await db.query(
      `SELECT n.workspace_id::text AS workspace, a.id AS meeting,
 '${spec.nodeType}:'||n.id::text AS key, ${details}
 to_char(greatest(n.created_at,n.updated_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
 FROM ${spec.table} n JOIN assets a ON a.workspace_id=$1 AND a.id=(${owner})::text
 WHERE n.workspace_id=$1 AND a.id=ANY($2::text[]) AND n.node_status='active' AND n.retracted_at IS NULL
 ${kind === 'counterfactual' ? '' : "AND n.confidentiality IN ('public','internal')"}
 AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE AND a.confidentiality IN ('public','internal')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true' ORDER BY n.id`,
      [ws, ids],
    );
    nodes.push(...rows);
  }
  const { rows } = await db.query(
    `SELECT r.workspace_id::text AS workspace,r.id::text AS id,a.id AS meeting,
 r.src_type||':'||r.src_id::text AS "from",r.dst_type||':'||r.dst_id::text AS "to",r.rel,r.layer,r.evidence,
 ${logic ? "CASE WHEN r.rel='supersedes' THEN r.attrs->>'reason' END AS reason," : ''}
 to_char(greatest(r.created_at,r.updated_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
 FROM mn_relations r JOIN assets a ON a.workspace_id=$1 AND a.id=r.meeting_id::text
 WHERE r.workspace_id=$1 AND (r.layer='L2' OR (r.layer='L1' AND r.rel IN ('implements','underpins','blocks','resolves'${logic ? ", 'rejected_at', 'contested_by', 'threatens', 'inverse_of'" : ''}))) AND r.status='active' AND a.id=ANY($2::text[])
 AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE AND a.confidentiality IN ('public','internal')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true' ORDER BY r.id`,
    [ws, ids],
  );
  for (const { evidence, ...row } of rows) {
    const items = Array.isArray(evidence) ? evidence : [];
    edges.push({
      ...row,
      quote: typeof items[0]?.quote === 'string' ? items[0].quote : '',
      turns: items.map((t) => t?.turn),
    });
  }
  return { nodes, edges };
}
const groups = {
  delivery: ['progresses', 'completes', 'cancels'],
  decisions: ['based_on', 'reaffirms', 'supersedes'],
  questions: ['resolves', 're_raises'],
  hypotheses: ['confirms', 'falsifies'],
  alternatives: ['validates', 'invalidates'],
  identity: ['same_as'],
  references: ['reuses'],
};
type Trial = Omit<EvolutionInput, 'docs'> & {
  docs: (EvolutionInput['docs'][number] & Partial<WorkDoc>)[];
  isolated?: Proposal[];
  isolatedFirst?: Proposal[];
  base?: Record<'first' | 'back', Proposal[]>;
  anchors?: Awaited<ReturnType<typeof readActionAnchors>>;
} & Pick<Parameters<typeof freezeStack>[0], 'refs' | 'catalog' | 'deny'>;
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
// Blind retrieval uses only the original action at the exact endpoint, never the whole prior meeting.
function namedEndpoints(input: Trial) {
  const quotes = new Map<string, string>();
  for (const d of input.docs) {
    if (d.workspace !== input.workspace || !d.nodes?.length) continue;
    const locate = sourceLocator(d.text);
    for (const f of sourceActions({ ...d, title: '', goals: [], nodes: d.nodes })) {
      const anchored = input.anchors?.some(
        (a) =>
          a.workspace === d.workspace && a.meeting === d.id && a.key === f.key && locate(f.quote, a.turns),
      );
      if (anchored) quotes.set(JSON.stringify([d.id, f.key]), norm(f.quote));
    }
  }
  return quotes;
}
// Project transfer is a counterfactual experiment. Never feed inferred labels back into the graph.
function transferStudy(input: Trial, paths: EvolutionPath[], initial: boolean, family: Map<string, string>) {
  const data = { ...input, roots: new Set<string>() };
  const blind = { ...data, refs: [] };
  const base = { name: 'baseline', rows: input.base?.[initial ? 'first' : 'back'] ?? [] };
  const isolated = initial ? input.isolatedFirst ?? input.isolated : input.isolated;
  const single = freezeStack(blind, [{ name: 'single', rows: isolated ?? [] }], initial);
  const prior = freezeStack(blind, [base], initial);
  const pairs = paths.flatMap((p) => {
    const forward = { target: p.meeting, source: p.prior, rel: p.relations[0] };
    return initial ? [forward] : [forward, { ...forward, target: p.prior, source: p.meeting }];
  });
  function arm(relationships?: string[], multiple = false) {
    const proposals: { meeting: string; scope: string }[] = [];
    const support = new Map<string, Set<string>>();
    for (const { target, source, rel } of pairs) {
      if (relationships && !relationships.includes(rel)) continue;
      const pick = single.kept.get(source)?.find((x) => x.kind === 'project' && !x.novel);
      if (!pick) continue;
      if (initial) {
        const old = prior.docs.get(source)!.when;
        const current = prior.docs.get(target)!.when;
        if (!old || !current || old >= current || !prior.kept.get(source)?.some((x) => x.id === pick.id))
          continue;
      }
      if (input.deny.has(target + ':' + pick.id)) continue;
      const sources = support.get(target) ?? new Set<string>();
      sources.add(family.get(source)!);
      support.set(target, sources);
      proposals.push({ meeting: target, scope: pick.id });
    }
    const rows = proposals.filter((r) => !multiple || support.get(r.meeting)!.size >= 2);
    const scored = freezeStack(data, [base, { name: 'neighbors', rows }], initial);
    const layer = scored.frozen[1];
    return {
      gain: scored.score(layer.gain),
      covered: scored.kept.size,
      competing: layer.competing,
      disagree: layer.disagree,
    };
  }
  const touched = new Set(pairs.map((p) => p.target));
  return {
    baseline: prior.kept.size,
    touched: touched.size,
    gaps: [...touched].filter((id) => !prior.kept.has(id)).length,
    delivery: arm(groups.delivery),
    decisions: arm(groups.decisions),
    all: arm(),
    multiple: arm(undefined, true),
    deliveryAndDecisions: arm([...groups.decisions, ...groups.delivery]),
  };
}

export function evolutionStudy(input: Trial) {
  const first = evolutionGraph(input, true),
    back = evolutionGraph(input, false);
  const quotes = namedEndpoints(input);
  // Neither the graph nor the action evidence sees the reference assignments.
  const { docs, refs } = freezeStack({ ...input, roots: new Set() }, [], false);
  const truth = (id: string) =>
    refs.filter((r) => r.meetingId === id && r.kind === 'project').map((r) => r.scopeId);
  const visible = input.docs.filter((d) => d.workspace === input.workspace);
  const family = evolutionFamilies(visible);
  function report(all: EvolutionPath[], initial: boolean) {
    // Uniform earlier meeting families, one unambiguous project each. No target labels in selection.
    const cache = new Map<string, number | null>();
    function control(id: string, wanted: string[]) {
      if (cache.has(id)) return cache.get(id)!;
      const target = visible.find((d) => d.id === id)!;
      const pool = new Map<string, Set<string>>();
      for (const d of visible) {
        const f = family.get(d.id)!;
        if (f === family.get(id) || !d.day || d.day >= target.day || !Number.isFinite(Date.parse(d.day)))
          continue;
        if (initial && (!d.when || d.when > (input.runs.get(id) ?? ''))) continue;
        const s = pool.get(f) ?? new Set<string>();
        for (const p of truth(d.id)) s.add(p);
        pool.set(f, s);
      }
      const options = [...pool.values()]
        .filter((s) => s.size === 1)
        .map((s) => [...s][0])
        .filter((p) => !input.deny.has(id + ':' + p));
      const value = options.length ? options.filter((p) => wanted.includes(p)).length / options.length : null;
      cache.set(id, value);
      return value;
    }
    const direct = all.filter((p) => p.ids.length === 1);
    const select = (rels: string[]) => direct.filter((p) => rels.includes(p.relations[0]));
    const baseline = new Set(select(groups.delivery).map((p) => p.meeting));
    const eligible = direct.filter((p) => p.relations[0] !== 'reuses');
    function candidates(paths: EvolutionPath[], seeded: boolean) {
      const rows: { meeting: string; scope: string }[] = [];
      for (const p of paths) {
        if (p.relations.includes('reuses')) continue;
        const until = input.runs.get(p.meeting) ?? '';
        const quote = quotes.get(JSON.stringify([p.prior, p.end]));
        for (const s of input.catalog) {
          if (
            s.workspace !== input.workspace ||
            s.kind !== 'project' ||
            s.status !== 'active' ||
            input.deny.has(p.prior + ':' + s.id)
          )
            continue;
          if (initial && (!s.createdAt || s.createdAt >= until)) continue;
          if (seeded) {
            if (
              !refs.some(
                (r) =>
                  r.meetingId === p.prior &&
                  r.scopeId === s.id &&
                  r.confirmed &&
                  (!initial || (r.boundAt && r.boundAt < until)),
              )
            )
              continue;
          } else if (!quote || norm(s.name).length < 2 || !quote.includes(norm(s.name))) continue;
          rows.push({ meeting: p.meeting, scope: s.id });
        }
      }
      const result = freezeStack({ ...input, roots: new Set() }, [{ name: 'trial', rows }], false);
      const { covered, project } = result.score(result.kept);
      return { covered, project, competing: result.frozen[0].competing };
    }
    function measure(paths: EvolutionPath[], exclude: string[] = []) {
      const buckets = new Map<string, Set<string>>();
      for (const p of paths) {
        const set = buckets.get(p.meeting) ?? new Set<string>();
        set.add(p.prior);
        buckets.set(p.meeting, set);
      }
      const other = new Set(eligible.filter((p) => !exclude.includes(p.relations[0])).map((p) => p.meeting));
      const stats = {
        edges: paths.length,
        targets: buckets.size,
        added: 0,
        exclusive: 0,
        hit: 0,
        conflict: 0,
        unknown: 0,
        ambiguous: 0,
        denied: 0,
        missingSource: 0,
        comparable: 0,
        observed: 0,
        expected: 0,
      };
      for (const [target, prior] of buckets) {
        if (!baseline.has(target)) stats.added++;
        if (!other.has(target)) stats.exclusive++;
        const projects = new Set([...prior].flatMap(truth));
        if (!projects.size) {
          stats.missingSource++;
          continue;
        }
        if (projects.size > 1) {
          stats.ambiguous++;
          continue;
        }
        const [only] = projects;
        if (input.deny.has(target + ':' + only)) {
          stats.denied++;
          continue;
        }
        const expected = truth(target);
        if (!expected.length) stats.unknown++;
        else {
          const hit = expected.includes(only);
          if (hit) stats.hit++;
          else stats.conflict++;
          const chance = control(target, expected);
          if (chance !== null) {
            stats.comparable++;
            stats.expected += chance;
            if (hit) stats.observed++;
          }
        }
      }
      return stats;
    }
    const byRelation = Object.fromEntries(L2_RELS.map((rel) => [rel, measure(select([rel]), [rel])]));
    const families = Object.fromEntries(
      Object.entries(groups).map(([name, rels]) => [name, measure(select(rels), rels)]),
    );
    const chains = all.filter((p) => p.hops > 1 && !p.via);
    const contexts = all.filter((p) => p.via && p.hops === 1);
    const extended = all.filter((p) => p.via && p.hops > 1);
    const evidence = new Map<string, Set<string>>();
    for (const p of eligible) {
      if (!truth(p.prior).length) continue;
      const s = evidence.get(p.meeting) ?? new Set<string>();
      s.add(family.get(p.prior)!);
      evidence.set(p.meeting, s);
    }
    const corroborated = measure(eligible.filter((p) => (evidence.get(p.meeting)?.size ?? 0) > 1));
    return {
      sharedWork: sharedWorkStudy(input, all, initial),
      transfer: transferStudy(input, eligible, initial, family),
      byRelation,
      families,
      named: candidates(all, false),
      namedDirect: candidates(eligible, false),
      seeded: candidates(eligible, true),
      corroborated,
      combined: measure(eligible),
      deliveryAndDecisions: measure(select([...groups.delivery, ...groups.decisions])),
      newDecisions: measure(select(groups.decisions).filter((p) => !baseline.has(p.meeting))),
      chains: measure(chains),
      contexts: measure(contexts),
      extended: measure(extended),
      depth: all.reduce((max, p) => Math.max(max, p.hops), 0),
    };
  }
  return {
    total: docs.size,
    raw: input.edges.filter((e) => e.layer !== 'L1' && e.workspace === input.workspace && docs.has(e.meeting))
      .length,
    first: report(first, true),
    back: report(back, false),
  };
}
