import { kernel } from '../../src/modules/meeting-notes/scope/projectResidual.js';
import { activityLocator } from '../../src/modules/meeting-notes/scope/activityTurns.js';
import { meetingFamilies } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import type { Input as Evidence } from './meeting-activity-sources.js';
import { freezeStack } from '../../scripts/knowledge/meeting-stack.js';

type Grade = Parameters<typeof freezeStack>[0];
type Input = Pick<Grade, 'workspace' | 'catalog'> &
  Pick<Evidence, 'facts' | 'runs' | 'base'> & {
    docs: (Grade['docs'][number] & { text: string })[];
    finished: ReadonlyMap<string, string>;
  };
type Feedback = Pick<Grade, 'refs' | 'deny'>;
type Sim = (i: number, j: number) => number;

// Greedy facility location. Choose the next meeting that improves the
// representation of the earlier pool most, before reading a single answer.
export function choose(pool: number[], sim: Sim, budget: number) {
  const best = pool.map(() => 0),
    picked: number[] = [];
  while (picked.length < budget && picked.length < pool.length) {
    let at = -1,
      high = -1;
    for (const i of pool) {
      if (picked.includes(i)) continue;
      const gain = pool.reduce((sum, j, k) => sum + Math.max(0, sim(i, j) - best[k]), 0);
      if (gain > high) {
        at = i;
        high = gain;
      }
    }
    if (at < 0) break;
    picked.push(at);
    pool.forEach((j, k) => (best[k] = Math.max(best[k], sim(at, j))));
  }
  return picked;
}

function evidence(x: Input, d: Input['docs'][number], first: boolean) {
  const runs = x.runs.filter(
    (r) => r.workspace === x.workspace && r.meeting === d.id && (first ? r.first : r.last),
  );
  const [r] = runs;
  if (runs.length !== 1 || !r.runId || !r.at || r.at < d.when || (first && x.finished.get(d.id) !== r.at))
    return;
  const facts = x.facts.filter(
    (f) =>
      f.workspaceId === x.workspace &&
      f.meetingId === d.id &&
      f.runId === r.runId &&
      f.createdAt &&
      f.createdAt >= d.when &&
      f.createdAt <= r.at &&
      f.quote &&
      Array.isArray(f.turns),
  );
  const locate = facts.length ? activityLocator(d.text) : undefined;
  const phrases = new Set<string>();
  for (const f of facts) {
    if (!locate?.(f.quote, f.turns)) continue;
    phrases.add(f.quote);
    if (f.subject && f.quote.includes(f.subject)) phrases.add(f.subject);
  }
  return { at: r.at, stage: [...phrases].sort().join('\n') };
}

const tally = () => ({ hit: 0, conflict: 0, unknown: 0, rejected: 0, abstain: 0 });
export async function clarify(x: Input, load: () => Promise<Feedback>) {
  if (!x.workspace) throw Error('missing workspace');
  const docs = x.docs
    .filter((d) => d.workspace === x.workspace)
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
  const families = meetingFamilies(docs, new Map(docs.flatMap((d) => (d.family ? [[d.id, d.family]] : []))));
  const seen = new Set<string>();
  const unique = docs.flatMap((d, i) => {
    const family = families.get(d.id)!;
    if (!d.when || seen.has(family)) return [];
    seen.add(family);
    return [i];
  });
  // Entire UTC ingestion days stay together. No evaluation meeting, even
  // without a project, can influence which examples get a question.
  const day = (i: number) => docs[i].when.slice(0, 10);
  const cut = unique.length ? day(unique[Math.floor(unique.length / 2)]) : '';
  const prior = unique.filter((i) => day(i) < cut),
    targets = unique.filter((i) => day(i) >= cut);
  const body = kernel(docs.map((d) => d.text.replace(/<!--[\s\S]*?(?:-->|$)/gu, ' ')));
  const grade = {
    workspace: x.workspace,
    docs,
    catalog: x.catalog,
    roots: new Set<string>(),
    refs: [],
    deny: new Set<string>(),
  };
  function prepare(first: boolean) {
    const pass = first ? 'first' : 'back';
    const baseline = freezeStack(grade, [{ name: 'base', rows: x.base[pass] }], first).kept;
    const rows = docs.map((d) => evidence(x, d, first));
    const stage = kernel(rows.map((r) => r?.stage ?? ''));
    const pool = prior.filter(
      (i) => body.populated(i) && rows[i] && (!first || rows[i]!.at.slice(0, 10) < cut),
    );
    const similarity: Sim = (i, j) => (body.row(i)[j] + stage.row(i)[j]) / 2;
    const limit = Math.min(10, pool.length);
    const active = choose(pool, similarity, limit);
    const regular = Array.from(
      { length: limit },
      (_, k) => pool[Math.floor(((k + 0.5) * pool.length) / limit)],
    );
    // Freeze rankings without labels. Availability can subsequently remove
    // unanswered examples. A tie across different projects is an abstention.
    const queries = targets.map((i) => ({ i, ready: !!rows[i], body: body.row(i), stage: stage.row(i) }));
    return {
      active,
      regular,
      pool,
      queries,
      baseline,
      stageRows: new Set(pool.filter((i) => stage.populated(i))),
      stage: targets.filter((i) => stage.populated(i)).length,
    };
  }
  const first = prepare(true),
    back = prepare(false);
  const { refs, deny } = await load();
  const frozen = freezeStack({ ...grade, refs, deny }, [], false);
  const known = (i: number) => frozen.refs.filter((r) => r.meetingId === docs[i].id && r.kind === 'project');
  function evaluate(data: typeof first, early: boolean) {
    function ask(selected: number[], observed = false) {
      const answers = new Map<number, string>();
      for (const i of selected) {
        const labels = known(i);
        if (labels.length !== 1) continue;
        const [r] = labels,
          created = frozen.active.get(r.scopeId)?.createdAt;
        if (early && (!created || created.slice(0, 10) >= cut)) continue;
        if (
          observed &&
          (!r.boundAt || r.boundAt < docs[i].when || r.boundAt < created! || r.boundAt.slice(0, 10) >= cut)
        )
          continue;
        answers.set(i, r.scopeId);
      }
      const projects = new Set(answers.values());
      // Today's descriptions may have been edited later. This arm measures
      // a hypothetical answer with context, never a verified first prediction.
      const identities = [...projects].map((id) => {
        const s = frozen.active.get(id)!;
        return {
          id,
          name: body.probe(s.name),
          dossier: body.probe([s.name, s.description ?? ''].join('\n')),
        };
      });
      const uniqueLeader = (scores: Iterable<[string, number]>) => {
        let high = 0;
        const top = new Set<string>();
        for (const [p, value] of scores) {
          if (value <= 0 || value < high) continue;
          if (value > high) {
            high = value;
            top.clear();
          }
          top.add(p);
        }
        return top.size === 1 ? [...top][0] : undefined;
      };
      const rank = (v: Float64Array) =>
        uniqueLeader([...answers].map(([j, p]): [string, number] => [p, v[j]]));
      const name = tally(),
        dossier = tally(),
        dossierGain = tally();
      const reference = { reachable: 0, missing: 0, unknown: 0 };
      const nearest = tally(),
        agree = tally(),
        gain = tally();
      for (const q of data.queries) {
        const id = docs[q.i].id,
          labels = known(q.i);
        reference[
          !labels.length ? 'unknown' : labels.some((r) => projects.has(r.scopeId)) ? 'reachable' : 'missing'
        ]++;
        const check = (p?: string) => {
          if (!p) return 'abstain';
          if (deny.has(id + ':' + p)) return 'rejected';
          if (!labels.length) return 'unknown';
          return labels.some((t) => t.scopeId === p) ? 'hit' : 'conflict';
        };
        const by = (key: 'name' | 'dossier') =>
          q.ready ? uniqueLeader(identities.map((d) => [d.id, d[key][q.i]] as [string, number])) : undefined;
        const choice = by('dossier');
        name[check(by('name'))]++;
        dossier[check(choice)]++;
        if (!data.baseline.has(id)) dossierGain[check(choice)]++;
        const p = q.ready ? rank(q.body) : undefined;
        const both = p && rank(q.stage) === p ? p : undefined;
        nearest[check(p)]++;
        agree[check(both)]++;
        if (!data.baseline.has(id)) gain[check(both)]++;
      }
      return {
        asked: selected.length,
        answered: answers.size,
        projects: projects.size,
        withDescription: identities.filter((d) => frozen.active.get(d.id)?.description?.trim()).length,
        withStage: [...answers.keys()].filter((i) => data.stageRows.has(i)).length,
        name,
        dossier,
        dossierGain,
        reference,
        nearest,
        agree,
        gain,
      };
    }
    return {
      stage: data.stage,
      available: data.pool.length,
      active: ask(data.active),
      regular: ask(data.regular),
      ...(early ? { observed: ask(data.active, true) } : {}),
      all: ask(data.pool),
    };
  }
  return {
    total: docs.length,
    families: unique.length,
    targets: targets.length,
    first: evaluate(first, true),
    back: evaluate(back, false),
  };
}
