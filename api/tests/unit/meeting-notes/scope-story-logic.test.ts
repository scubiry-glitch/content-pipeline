import { it, expect, vi } from 'vitest';
import { storyLogic } from '../../../src/modules/meeting-notes/scope/storyLogic.js';
import type { EvolutionInput } from '../../../src/modules/meeting-notes/scope/evolutionGraph.js';
const workspace = 'w';
const docs = ['决定建立展陈试点', '试点拆出东馆展陈', '试点另行拆出西馆展陈', '东西两馆统一验收'].map(
  (text, i) => ({ workspace, id: String(i), day: '2025-02-0' + (i + 1), when: String(i + 1), text }),
);
const nodes = docs.map((d) => ({ workspace, meeting: d.id, at: d.when, key: 'mn.decision:' + d.id }));
const edge = (i: number, j: number, rel = 'based_on') => ({
  workspace,
  id: i + '-' + j,
  meeting: String(i),
  at: docs[i].when,
  from: nodes[i].key,
  to: nodes[j].key,
  rel,
  quote: docs[i].text,
  turns: [1],
});
const cohort: EvolutionInput = {
  workspace,
  docs,
  nodes,
  edges: [edge(1, 0), edge(2, 0), edge(3, 1), edge(3, 2)],
  runs: new Map(docs.map((d) => [d.id, d.when])),
};
it('finds distinct branches and convergence by decision identity, preserving evidence without asserting causality', () => {
  const r = storyLogic(cohort);
  expect(r.forks).toEqual([{ key: nodes[0].key, edges: ['1-0', '2-0'] }]);
  expect(r.joins).toEqual([{ key: nodes[3].key, edges: ['3-1', '3-2'] }]);
  expect(r.basis).toHaveLength(4);
  expect(storyLogic({ ...cohort, edges: [edge(1, 0), edge(2, 0, 'reaffirms')] }).forks).toEqual([]);
  expect(storyLogic({ ...cohort, edges: [edge(1, 0), edge(2, 0), edge(2, 1)] }).forks).toEqual([]);
});
it('excludes duplicate families, other topics and unverifiable edges', () => {
  const other = { ...nodes[0], key: 'mn.decision:other' };
  for (const patch of [{ to: other.key }, { workspace: 'z' }, { quote: '不存在的发言' }]) {
    expect(
      storyLogic({ ...cohort, nodes: [...nodes, other], edges: [edge(1, 0), { ...edge(2, 0), ...patch }] })
        .forks,
    ).toEqual([]);
  }
  expect(
    storyLogic({ ...cohort, docs: docs.map((d) => (d.id === '2' ? { ...d, family: '1' } : d)) }).forks,
  ).toEqual([]);
});
it('separates earlier dissent, changes of decision and evidence about its assumptions', () => {
  const t = { ...nodes[0], key: 'mn.tension:t' },
    a = { ...nodes[0], key: 'mn.assumption:a' };
  const trial = {
    ...cohort,
    nodes: [...nodes, t, a],
    edges: [
      edge(1, 0, 'supersedes'),
      { ...edge(0, 0, 'contested_by'), id: 't', layer: 'L1' as const, to: t.key },
      { ...edge(2, 0, 'confirms'), from: 'mn.meeting:2', to: a.key },
      { ...edge(0, 0, 'underpins'), id: 'a', layer: 'L1' as const, from: a.key },
    ],
  };
  const r = storyLogic(trial);
  expect(r.afterDissent.map((p) => p.relations)).toEqual([['supersedes', 'contested_by']]);
  expect(r.assumptions.map((p) => p.relations)).toEqual([['confirms', 'underpins']]);
  expect(r.replacements).toHaveLength(1);
  expect(r.forks).toEqual([]);
});

import { logicStudy, readLogic } from '../../../scripts/knowledge/meeting-story-logic.js';
it('requires both sides, incompatible alternatives and grounded speech for a two-sided dispute', () => {
  const tension = { workspace, key: 'mn.tension:t', meeting: '0', at: '1' };
  const text = '我支持统一验收。\n\n我要求分开验收。';
  const moments = [
    { who: '甲', turn: 1, quote: '我支持统一验收', stance: '支持统一验收' },
    { who: '乙', turn: 2, quote: '我要求分开验收', stance: '要求分开验收' },
  ];
  const info = { ...tension, conflict: '同一批是否分开验收', evidence: 'stated', moments };
  const trial = {
    ...cohort,
    docs: [{ ...docs[0], text }, ...docs.slice(1)],
    nodes: [...nodes, tension],
    edges: [
      edge(1, 0),
      {
        ...edge(0, 0, 'contested_by'),
        id: 't',
        layer: 'L1' as const,
        to: tension.key,
        quote: moments[0].quote,
      },
    ],
  };
  expect(logicStudy(trial, [info]).afterDissent).toMatchObject({ meetings: 1, bilateral: 1 });
  for (const patch of [
    { workspace: 'z' },
    { conflict: '' },
    { evidence: 'inferred' },
    { moments: [moments[0]] },
    { moments: [moments[0], { ...moments[1], who: '甲' }] },
    { moments: [moments[0], { ...moments[1], quote: '伪造原话' }] },
  ]) {
    expect(logicStudy(trial, [{ ...info, ...patch }]).afterDissent.bilateral).toBe(0);
  }
  expect(JSON.stringify(logicStudy(trial, [info]))).not.toContain('验收');
});
it('limits extra logic reads to visible workspace history and never reads labels', async () => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readLogic(db, '', []);
  expect(db.query).not.toHaveBeenCalled();
  await readLogic(db, 'w', ['0']);
  for (const [sql, values] of db.query.mock.calls) {
    expect(sql).toContain('a.workspace_id=$1');
    expect(sql).toContain('a.is_hidden IS NOT TRUE');
    expect(sql).toContain("a.confidentiality IN ('public','internal')");
    expect(values).toEqual(['w', ['0']]);
    expect(sql).not.toMatch(/mn_scope_members|UPDATE |INSERT /);
  }
});

it('grades each meeting pair once, after freezing the graph, and separates shared people from shared projects', () => {
  const bindings = docs.map((d) => ({
    workspace,
    meetingId: d.id,
    status: 'confirmed',
    personId: d.id === '3' ? 'new' : 'repeat',
  }));
  const refs = docs
    .slice(0, 3)
    .map((d) => ({ meetingId: d.id, scopeId: d.id === '2' ? 'q' : 'p', kind: 'project' }));
  const evidence = { bindings, refs, deny: new Set<string>() };
  const trial = { ...cohort, edges: [...cohort.edges, { ...edge(1, 0), id: 'again' }] };
  const r = logicStudy(trial, [], evidence).comparison!;
  expect(r.forks.shared).toMatchObject({ total: 2, hit: 1, conflict: 1 });
  expect(r.joins.distinct).toMatchObject({ total: 2, unknown: 2 });
  expect(r.basis.shared.total).toBe(2);
  expect(JSON.stringify(r)).not.toContain('repeat');
  const other = logicStudy(cohort, [], {
    ...evidence,
    bindings: bindings.map((b) => (b.meetingId === '0' ? { ...b, workspace: 'other' } : b)),
    deny: new Set(['1:p']),
    refs: [...refs, { ...refs[1], meetingId: '2' }],
  }).comparison!;
  expect(other.forks.unidentified).toMatchObject({ total: 2, excluded: 1, multiple: 1 });
  expect(other.forks.shared.total).toBe(0);
});

function review(input: EvolutionInput, ids: string[], deny: string[] = []) {
  const refs = ids.flatMap((scopeId, i) =>
    scopeId ? [{ meetingId: String(i), scopeId, kind: 'project' }] : [],
  );
  return logicStudy(input, [], { refs, deny: new Set(deny), bindings: [] }).structures!;
}
it('checks all branches jointly and does not let missing labels erase a known split', () => {
  const r = review(cohort, ['p', 'p', 'q', '']);
  expect(r.forks).toMatchObject({ total: 1, aligned: 0, split: 1 });
  expect(r.joins).toMatchObject({ total: 1, split: 1 });
  expect(review(cohort, ['p', 'p', 'p', '']).joins.unknown).toBe(1);
  expect(review(cohort, ['p', 'p', 'p', 'p']).forks.aligned).toBe(1);
  expect(review(cohort, ['p', 'p', 'p', 'p'], ['2:p']).forks.excluded).toBe(1);
});
it('distinguishes reversals from incompatible historical outcomes and deduplicates the target', () => {
  const input = {
    ...cohort,
    edges: [edge(1, 0, 'reaffirms'), edge(2, 0, 'supersedes'), edge(3, 0, 'supersedes')],
  };
  const r = review(input, ['p', 'p', 'p', 'q']);
  expect(r.decisionChanges).toMatchObject({ total: 1, split: 1 });
  expect(r.opposingResults.total).toBe(0);
  expect(
    review({ ...input, edges: [edge(1, 0, 'reaffirms'), edge(1, 0, 'supersedes')] }, []).decisionChanges
      .total,
  ).toBe(0);
  expect(
    review(
      {
        ...input,
        docs: docs.map((d) => (d.id === '2' ? { ...d, family: '1' } : d)),
        edges: input.edges.slice(0, 2),
      },
      [],
    ).decisionChanges.total,
  ).toBe(0);
});
it('compares opposite evidence only for the same original claim in independent meetings', () => {
  const a = { ...nodes[0], key: 'mn.assumption:uncertain' };
  const b = { ...nodes[0], key: 'mn.assumption:other' };
  const one = { ...edge(1, 0, 'confirms'), from: 'mn.meeting:1', to: a.key };
  const two = { ...edge(2, 0, 'falsifies'), from: 'mn.meeting:2', to: a.key };
  const input = { ...cohort, nodes: [...nodes, a, b], edges: [one, two] };
  const r = review(input, ['p', 'p', 'p']);
  expect(r.opposingResults).toMatchObject({ total: 1, aligned: 1 });
  expect(review({ ...input, edges: [one, { ...two, to: b.key }] }, []).opposingResults.total).toBe(0);
  expect(JSON.stringify(r)).not.toMatch(/uncertain|mn\.meeting|试点/);
});
it('counts a possible decision impact only when the same supporting fact is linked to the decision being revisited', () => {
  const a = { ...nodes[0], key: 'mn.assumption:old' };
  const b = { ...nodes[0], key: 'mn.decision:other' };
  const e = { ...edge(1, 0, 'falsifies'), from: 'mn.meeting:1', to: a.key };
  const link = { ...edge(0, 0, 'underpins'), id: 'local', layer: 'L1' as const, from: a.key };
  const change = edge(2, 0, 'supersedes');
  const input = { ...cohort, nodes: [...nodes, a, b], edges: [e, link, change] };
  const r = review(input, ['p', 'p', 'p']);
  expect(r.revisited.total).toBe(1);
  expect(r.replacedAfterChallenge.total).toBe(1);
  for (const patch of [
    { edges: [e, link, { ...change, to: b.key }] },
    { edges: [{ ...e, quote: '不存在' }, link, change] },
    { docs: docs.map((d) => (d.id === '1' ? { ...d, day: docs[2].day } : d)) },
  ])
    expect(review({ ...input, ...patch }, []).revisited.total).toBe(0);
  expect(
    review({ ...input, edges: [{ ...e, rel: 'confirms' }, link, change] }, []).replacedAfterChallenge.total,
  ).toBe(0);
});

it('retains visible project differences even when a manual exclusion blocks propagation', () => {
  const r = review(cohort, ['p', 'p', 'q', 'q'], ['2:p']);
  expect(r.forks).toMatchObject({ split: 0, excluded: 1, excludedWithSplit: 1 });
  expect(r.joins).toMatchObject({ split: 0, excluded: 1, excludedWithSplit: 1 });
  const missing = review(cohort, ['p', 'p', '', ''], ['2:p']);
  expect(missing.forks).toMatchObject({ excluded: 1, excludedWithSplit: 0 });
});
