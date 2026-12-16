import { factRoles, type RoleTrial } from '../../src/modules/meeting-notes/scope/factRoles.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

export async function factRoleStudy(
  input: RoleTrial,
  base: Record<'first' | 'back', Proposal[]>,
  encode: Parameters<typeof factRoles>[1],
  peerEncoder?: Parameters<typeof factRoles>[1],
) {
  const proposed = await factRoles(input, encode);
  const second = peerEncoder ? await factRoles(input, peerEncoder) : undefined;
  const grade = { ...input, roots: new Set<string>() };
  function pass(k: 'first' | 'back') {
    const rows = proposed[k];
    const first = k === 'first';
    const baseline = { name: 'baseline', rows: base[k] };
    const before = freezeStack(grade, [baseline], first);
    function compareAgainst(other: 'rotated' | 'unpaired' | 'work' | 'subject') {
      const change = {
        comparable: 0,
        changed: 0,
        correct: 0,
        broken: 0,
        bothWrong: 0,
        unknown: 0,
        multiple: 0,
      };
      for (const r of rows) {
        const paired = r.project.paired,
          rotated = r.project[other];
        if (!paired || !rotated) continue;
        change.comparable++;
        if (paired === rotated) continue;
        change.changed++;
        const actual = new Set(
          before.refs.filter((t) => t.meetingId === r.meeting && t.kind === 'project').map((t) => t.scopeId),
        );
        if (!actual.size) change.unknown++;
        else if (actual.size > 1) change.multiple++;
        else if (actual.has(paired)) change.correct++;
        else if (actual.has(rotated)) change.broken++;
        else change.bothWrong++;
      }
      return change;
    }
    function score(method: keyof (typeof rows)[number]['project'], sample = rows) {
      const attempts = sample.flatMap((r) =>
        [r.project[method], r.client[method]].flatMap((scope) =>
          scope ? [{ meeting: r.meeting, scope }] : [],
        ),
      );
      const f = freezeStack(grade, [baseline, { name: method, rows: attempts }], first);
      const detail = (s: ReturnType<typeof f.score>) => ({
        covered: s.covered,
        project: s.project,
        client: s.client,
        risk: s.risk,
        unknown: s.unknown,
      });
      return {
        alone: detail(f.score(f.admitted[1])),
        gain: detail(f.score(f.frozen[1].gain)),
        total: f.kept.size,
      };
    }
    const otherRows = new Map(second?.[k].map((x) => [x.meeting, x]));
    const common = rows.map((r) => {
      const other = otherRows.get(r.meeting);
      const same = (kind: 'project' | 'client') => {
        const result = { ...r[kind] };
        for (const method of Object.keys(result) as (keyof typeof result)[]) {
          if (result[method] !== other?.[kind][method]) delete result[method];
        }
        return result;
      };
      return { ...r, project: same('project'), client: same('client') };
    });
    const omitted = rows.filter((r) => r.literal === 0);
    return {
      consensus: second
        ? {
            paired: score('paired', common),
            crossChecked: score('crossChecked', common),
            agreement: score('agreement', common),
            corroborated: score('corroborated', common),
          }
        : undefined,
      baseline: before.score(before.kept),
      frames: rows.length,
      actionable: rows.filter((r) => r.action).length,
      omitted: omitted.length,
      change: compareAgainst('rotated'),
      unpairedChange: compareAgainst('unpaired'),
      workChange: compareAgainst('work'),
      subjectChange: compareAgainst('subject'),
      subject: score('subject'),
      work: score('work'),
      quote: score('quote'),
      unpaired: score('unpaired'),
      paired: score('paired'),
      rotated: score('rotated'),
      sensitive: score('sensitive'),
      literal: score('literal'),
      action: score('action'),
      corroborated: score('corroborated'),
      agreement: score('agreement'),
      crossChecked: score('crossChecked'),
      implicit: score('paired', omitted),
    };
  }
  return {
    n: input.docs.filter((d) => d.workspace === input.workspace).length,
    first: pass('first'),
    back: pass('back'),
  };
}
