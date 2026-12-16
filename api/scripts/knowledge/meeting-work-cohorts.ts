import { type Sample, groundedActions } from '../../src/modules/meeting-notes/scope/conditionalRanking.js';
import { prepareIntake } from '../../src/modules/meeting-notes/scope/intakeRetrieval.js';
import { growCohorts, type Evidence, unitMean } from '../../src/modules/meeting-notes/scope/workCohorts.js';
import { freezeStack, type Proposal } from './meeting-stack.js';
type Base = Record<'first' | 'back', Proposal[]>;
const counts = () => ({ total: 0, linked: 0, same: 0, different: 0, unknown: 0, mixed: 0, excluded: 0 });
export function gradeLinks(input: Sample, links: ReturnType<typeof growCohorts>, first: boolean, base: Base) {
  const grade = { ...input, roots: new Set<string>() };
  const { docs, active, refs } = freezeStack(grade, [], first);
  const all = counts(),
    late = counts(),
    lateProjects = new Set<string>(),
    sameProjects = new Set<string>();
  const labels: Proposal[] = [],
    two: Proposal[] = [];
  const project = (id: string) => [
    ...new Set(refs.filter((r) => r.kind === 'project' && r.meetingId === id).map((r) => r.scopeId)),
  ];
  const families = new Set<string>(),
    lateMeetings = new Set<string>();
  const versions = new Map<string, typeof input.docs>();
  for (const d of input.docs) {
    if (d.workspace !== input.workspace) continue;
    const key = d.family ?? d.id;
    versions.set(key, [...(versions.get(key) ?? []), d]);
  }
  for (const row of links) {
    const q = docs.get(row.meeting);
    if (!q) continue;
    const target = project(q.id),
      created = active.get(target[0])?.createdAt;
    const delayed =
      input.triggered.has(q.id) && q.when && target.length === 1 && created && created >= q.when;
    const metrics = delayed ? [all, late] : [all];
    if (delayed) {
      lateProjects.add(target[0]);
      lateMeetings.add(q.id);
    }
    for (const s of metrics) s.total++;
    if (!row.peers.length) continue;
    const sources = row.peers.map((id) => docs.get(id));
    const groups = new Set(sources.map((s) => s?.family ?? s?.id));
    if (
      groups.size !== sources.length ||
      groups.has(q.family ?? q.id) ||
      sources.some((s) => !s || (first && (!s.when || s.when >= q.when)))
    )
      throw Error('invalid cohort evidence');
    const members = sources.flatMap((d) => versions.get(d!.family ?? d!.id) ?? []);
    const expected = row.peers.map(project);
    const options = new Set(members.flatMap((d) => project(d.id)));
    const excluded = [...options].some((id) =>
      [q.id, ...members.map((d) => d.id)].some((m) => input.deny.has(m + ':' + id)),
    );
    const verdict = excluded
      ? 'excluded'
      : options.size > 1 || target.length > 1
        ? 'mixed'
        : !target.length || expected.some((ids) => !ids.length)
          ? 'unknown'
          : options.has(target[0])
            ? 'same'
            : 'different';
    for (const s of metrics) {
      s.linked++;
      s[verdict]++;
    }
    if (delayed && verdict === 'same') sameProjects.add(target[0]);
    families.add(JSON.stringify([...groups, q.family ?? q.id].sort()));
    // Project transfer is a separate experiment. Never use an inferred choice
    // to label a subsequent meeting or to rescue an unnamed source.
    const visible = (t?: string) => !first || !!(t && t < q.when);
    const available = row.peers.map((id) => [
      ...new Set(
        input.refs
          .filter(
            (r) =>
              r.meetingId === id &&
              r.kind === 'project' &&
              active.get(r.scopeId)?.kind === 'project' &&
              visible(r.boundAt) &&
              visible(active.get(r.scopeId)?.createdAt),
          )
          .map((r) => r.scopeId),
      ),
    ]);
    const scope = available[0]?.[0];
    // A sibling version may veto a source but never supply a missing vote.
    const disagrees = members.some(
      (d) =>
        visible(d.when) &&
        (input.deny.has(d.id + ':' + scope) ||
          input.refs.some(
            (r) =>
              r.meetingId === d.id &&
              r.kind === 'project' &&
              active.get(r.scopeId)?.kind === 'project' &&
              r.scopeId !== scope &&
              visible(r.boundAt) &&
              visible(active.get(r.scopeId)?.createdAt),
          )),
    );
    if (
      !scope ||
      disagrees ||
      available.some((ids) => ids.length !== 1 || ids[0] !== scope) ||
      [q.id, ...row.peers].some((id) => input.deny.has(id + ':' + scope))
    )
      continue;
    const pick = { meeting: q.id, scope };
    labels.push(pick);
    if (available.length >= 2) two.push(pick);
  }
  const score = (rows: Proposal[]) => {
    const s = freezeStack(
      grade,
      [
        { name: 'base', rows: base[first ? 'first' : 'back'] },
        { name: 'cohort', rows },
      ],
      first,
    );
    return {
      total: s.score(s.kept),
      gain: s.score(s.frozen[1].gain),
      latePicks: s.score(new Map([...s.frozen[1].gain].filter(([id]) => lateMeetings.has(id)))),
    };
  };
  const full = score(labels),
    double = score(two);
  return {
    all,
    late,
    lateProjects: lateProjects.size,
    sameProjects: sameProjects.size,
    sets: families.size,
    ...full,
    repeated: double.gain,
  };
}

export async function cohortStudy(input: Sample, base: Base, encode: Parameters<typeof prepareIntake>[1]) {
  const index = await prepareIntake(input, encode);
  const originals = new Map(input.docs.filter((d) => d.workspace === input.workspace).map((d) => [d.id, d]));
  const grade = { ...input, docs: index.rows.map((r) => ({ ...originals.get(r.id)!, family: r.family })) };
  type Mode = Parameters<typeof growCohorts>[3];
  const frozen = new Map<Mode, ReturnType<typeof growCohorts>>();
  async function pass(first: boolean) {
    const actions = groundedActions(input, first);
    const phrases = [...new Set(actions.values())];
    const vectors = phrases.length ? await encode(phrases) : [];
    if (vectors.length !== phrases.length) throw Error('incomplete action evidence');
    const evidence = new Map(phrases.map((s, i) => [s, unitMean(vectors[i])]));
    const docs: Evidence[] = index.rows.map((r) => ({
      id: r.id,
      family: r.family,
      when: r.when,
      workspace: input.workspace,
      triggered: input.triggered.has(r.id),
      views: [
        unitMean(r.passages.filter((_, i) => i % 2 === 0)),
        unitMean(r.passages.filter((_, i) => i % 2 === 1)),
      ],
      goal: r.title,
      action: evidence.get(actions.get(r.id) ?? '') ?? [],
    }));
    const study = (mode: Mode) => {
      const links = growCohorts(input.workspace, docs, first, mode);
      if (first) frozen.set(mode, links);
      return gradeLinks(grade, links, first, base);
    };
    return {
      split: study('split'),
      nearest: study('nearest'),
      goal: study('goal'),
      action: study('action'),
      pair: study('pair'),
      mean: study('mean'),
    };
  }
  const first = await pass(true);
  // Do not search again. Only the independent sources selected at arrival
  // can resolve their original anonymous link after registration.
  const resolve = (mode: Mode) => gradeLinks(grade, frozen.get(mode)!, false, base);
  return {
    total: index.rows.length,
    first,
    frozen: {
      split: resolve('split'),
      nearest: resolve('nearest'),
      goal: resolve('goal'),
      action: resolve('action'),
      pair: resolve('pair'),
      mean: resolve('mean'),
    },
    back: await pass(false),
  };
}
