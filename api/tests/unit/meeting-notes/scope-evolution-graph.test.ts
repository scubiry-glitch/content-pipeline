import { feedbackFreeReport } from '../../../scripts/knowledge/meeting-feedback-free.js';
import { it, expect, vi } from 'vitest';
import {
  evolutionGraph,
  type EvolutionInput,
} from '../../../src/modules/meeting-notes/scope/evolutionGraph.js';
import { evolutionStudy, readEvolution } from '../../../scripts/knowledge/meeting-evolution.js';
import { L2_RELS } from '../../../src/modules/meeting-notes/runs/staged/prompts/align.js';
const workspace = 'w';
const text = [
  '决定在三个城市试点代理制',
  '保留代理制并指定首批城市',
  '试点反馈后放弃原先的代理制',
  '今后只参考试点的教训',
];
const docs = text.map((s, i) => ({
  workspace,
  id: String(i),
  day: '2025-01-0' + (i + 1),
  when: String(i + 1),
  text: s,
}));
const nodes = docs.map((d) => ({ workspace, key: 'mn.decision:' + d.id, meeting: d.id, at: d.when }));
function edge(i: number, rel: string) {
  return {
    workspace,
    id: 'e' + i,
    meeting: String(i),
    from: nodes[i].key,
    to: nodes[i - 1].key,
    rel,
    at: docs[i].when,
    quote: text[i],
    turns: [1],
  };
}
const edges = [edge(1, 'based_on'), edge(2, 'supersedes')];
const refs = docs.map((d) => ({ meetingId: d.id, scopeId: d.id === '2' ? 'q' : 'p', kind: 'project' }));
function batch(): EvolutionInput {
  return { workspace, docs, nodes, edges, runs: new Map(docs.map((d) => [d.id, d.when])) };
}
const grade = {
  refs,
  deny: new Set<string>(),
  catalog: ['p', 'q'].map((id) => ({
    workspace,
    id,
    kind: 'project' as const,
    status: 'active',
    name: id,
    createdAt: '0',
  })),
};
it('follows the exact decision through a reversal, preserving direction and trace', () => {
  const paths = evolutionGraph(batch(), false);
  expect(paths.filter((p) => p.meeting === '2')).toMatchObject([
    { prior: '1', relations: ['supersedes'], ids: ['e2'] },
    { prior: '0', relations: ['supersedes', 'based_on'], ids: ['e2', 'e1'] },
  ]);
});
it('never traverses an unrelated decision just because two topics share a meeting', () => {
  const x = batch();
  x.nodes = [...nodes, { ...nodes[1], key: 'mn.decision:other' }];
  x.edges = [edges[0], { ...edges[1], to: 'mn.decision:other' }];
  expect(evolutionGraph(x, false).some((p) => p.ids.length > 1)).toBe(false);
});
it('checks the whole path at the target cutoff without using a future rerun', () => {
  const x = batch();
  x.edges = [{ ...edges[0], at: '4' }, edges[1]];
  expect(evolutionGraph(x, true)).toHaveLength(1);
  expect(evolutionGraph(x, false)).toHaveLength(3);
  x.edges = [{ ...edges[0], at: '3' }, edges[1]];
  expect(evolutionGraph(x, true).map((p) => p.meeting)).toEqual(['2', '2']);
});
it('rejects invalid source, type, quote, turns, time, duplicates and foreign evidence', () => {
  for (const patch of [
    { workspace: 'z' },
    { from: 'mn.decision:2' },
    { to: 'mn.decision:1' },
    { turns: [7] },
    { quote: '另一场会议的记录' },
    { rel: 'progresses' },
    { rel: 'invented' },
    { rel: 'constructor' },
  ])
    expect(evolutionGraph({ ...batch(), edges: [{ ...edges[0], ...patch }] }, false)).toEqual([]);
  for (const patch of [
    { family: '0' },
    { workspace: 'x' },
    { day: docs[0].day },
    { text: docs[0].text },
    { text: '<!--' + text[1] + '-->' },
  ])
    expect(evolutionGraph({ ...batch(), docs: [docs[0], { ...docs[1], ...patch }] }, false)).toEqual([]);
});
it('counts each non-delivery addition once, shows per-relation risk, never imports labels into the graph', () => {
  const r = evolutionStudy({ ...batch(), ...grade }).back;
  expect(Object.keys(r.byRelation).sort()).toEqual([...L2_RELS].sort());
  expect(r.byRelation.supersedes).toMatchObject({ targets: 1, hit: 0, conflict: 1 });
  expect(r.byRelation.based_on).toMatchObject({ targets: 1, hit: 1 });
  expect(r.combined).toMatchObject({ targets: 2, added: 2, hit: 1, conflict: 1 });
  expect(r.chains).toMatchObject({ targets: 1, conflict: 1 });
  expect(evolutionStudy({ ...batch(), ...grade, refs: [] }).first.combined.missingSource).toBe(2);
});
it('keeps judgment reuse as a visible reference but excludes it from assignment and evolution chains', () => {
  const x = batch();
  x.nodes = [...nodes, { ...nodes[0], key: 'mn.judgment:a' }];
  x.edges = [{ ...edge(3, 'reuses'), from: 'mn.meeting:3', to: 'mn.judgment:a' }];
  const r = evolutionStudy({ ...x, ...grade }).back;
  expect(r.byRelation.reuses.targets).toBe(1);
  expect(r.combined.targets).toBe(0);
});
it('counts a multi-project conflict once and never overrides a human veto', () => {
  const x = batch();
  x.edges = [...edges, { ...edge(2, 'based_on'), id: 'other', to: nodes[0].key }];
  const r = evolutionStudy({ ...x, ...grade, refs: [refs[0], { ...refs[1], scopeId: 'q' }, refs[2]] }).back;
  expect(r.combined.ambiguous).toBe(1);
  const denied = evolutionStudy({ ...batch(), ...grade, deny: new Set(['1:p']) }).back;
  expect(denied.combined.hit).toBe(0);
});
it('queries visible local endpoints, including the original question and withdrawn-decision history', async () => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readEvolution(db, 'w', []);
  expect(db.query).not.toHaveBeenCalled();
  await readEvolution(db, 'w', ['m']);
  const sql = db.query.mock.calls.map((c) => c[0]).join(' ');
  for (const term of [
    'a.workspace_id=$1',
    'n.workspace_id=$1',
    'n.first_raised_meeting_id',
    'n.updated_at',
    'r.updated_at',
    "r.status='active'",
    "r.layer='L2'",
    'a.is_hidden IS NOT TRUE',
    'n.retracted_at IS NULL',
    "a.confidentiality IN ('public','internal')",
  ])
    expect(sql).toContain(term);
  expect(sql).not.toMatch(/last_raised_meeting_id|mn_scope_members|is_current/);
});
it('links a status report to its supporting decision through a quoted implementation, never via meeting alone', () => {
  const x = batch();
  x.nodes = [...nodes, { ...nodes[1], key: 'mn.commitment:c' }];
  const move = { ...edge(2, 'progresses'), from: 'mn.meeting:2', to: 'mn.commitment:c' };
  const joint = {
    ...edge(1, 'implements'),
    id: 'joint',
    layer: 'L1' as const,
    from: 'mn.commitment:c',
    to: nodes[1].key,
  };
  x.edges = [move, joint, edges[0]];
  const trace = evolutionGraph(x, true).filter((p) => p.meeting === '2');
  expect(trace.map((p) => p.ids)).toEqual([['e2'], ['e2', 'joint'], ['e2', 'joint', 'e1']]);
  expect(trace[2].hops).toBe(2);
  for (const patch of [{ at: '4' }, { quote: '不在原文中' }, { to: nodes[0].key }, { rel: 'about' }]) {
    x.edges = [move, { ...joint, ...patch }, edges[0]];
    expect(evolutionGraph(x, true).filter((p) => p.meeting === '2')).toHaveLength(1);
  }
});
it('records a falsified assumption as evidence affecting a decision, not as its replacement', () => {
  const x = batch();
  x.nodes = [...nodes, { ...nodes[1], key: 'mn.assumption:a' }];
  x.edges = [
    { ...edge(2, 'falsifies'), from: 'mn.meeting:2', to: 'mn.assumption:a' },
    { ...edge(1, 'underpins'), layer: 'L1', from: 'mn.assumption:a', to: nodes[1].key },
  ];
  expect(evolutionGraph(x, true).map((p) => p.relations)).toEqual([
    ['falsifies'],
    ['falsifies', 'underpins'],
  ]);
  expect(evolutionStudy({ ...x, ...grade }).first.byRelation.supersedes.targets).toBe(0);
});
it('compares relation hits against independent earlier projects on the same evaluable targets', () => {
  const r = evolutionStudy({ ...batch(), ...grade }).back;
  expect(r.combined.comparable).toBe(2);
  expect(r.combined.expected).toBe(1);
  expect(r.combined.targets).toBe(
    r.combined.hit +
      r.combined.conflict +
      r.combined.unknown +
      r.combined.missingSource +
      r.combined.denied +
      r.combined.ambiguous,
  );
});

it('grades a named earlier action without reading any source or target membership', () => {
  const catalog = [{ ...grade.catalog[0], name: '代理制' }];
  const input = {
    ...batch(),
    ...grade,
    catalog,
    docs: docs.map((d, i) => ({
      ...d,
      nodes:
        i === 0
          ? [
              {
                key: nodes[0].key,
                kind: 'mn.decision',
                sourceText: d.text,
                originalAction: true,
                quote: d.text,
              },
            ]
          : [],
    })),
    anchors: [{ workspace, meeting: '0', key: nodes[0].key, turns: [1], at: '1' }],
  };
  const r = evolutionStudy(input);
  expect(r.first.named).toMatchObject({ covered: 2, project: { hit: 1, unknown: 1 } });
  expect(evolutionStudy({ ...input, refs: [] }).back.named).toMatchObject({
    covered: 2,
    project: { hit: 0, unknown: 2 },
  });
  expect(evolutionStudy({ ...input, anchors: [] }).back.named.covered).toBe(0);
  expect(evolutionStudy({ ...input, catalog: [{ ...catalog[0], createdAt: '2' }] }).first.named.covered).toBe(
    1,
  );
  expect(evolutionStudy({ ...input, deny: new Set(['0:p']) }).back.named.covered).toBe(0);
});
it('separates prior human seeds from later bindings and reports independent source support', () => {
  const input = {
    ...batch(),
    ...grade,
    refs: refs.map((r) => ({ ...r, confirmed: true, boundAt: '2' })),
    edges: [...edges, { ...edge(2, 'based_on'), to: nodes[0].key, id: 'other' }],
  };
  const r = evolutionStudy(input);
  expect(r.first.seeded).toMatchObject({ covered: 1, project: { hit: 0, conflict: 1 } });
  expect(r.back.seeded.covered).toBe(2);
  expect(r.back.corroborated).toMatchObject({ targets: 1, conflict: 1 });
  expect(evolutionStudy({ ...input, refs }).back.seeded.covered).toBe(0);
});

it('lets a later independent decision identify an earlier gap only on backfill, never recursively', () => {
  const trial = {
    ...batch(),
    ...grade,
    isolated: [{ meeting: '2', scope: 'p' }],
    base: { first: [], back: [{ meeting: '2', scope: 'p' }] },
  };
  const r = evolutionStudy(trial);
  expect(r.first.transfer.all.gain.covered).toBe(0);
  expect(r.back.transfer.all.gain).toMatchObject({ covered: 1, project: { hit: 1 } });
  expect(r.back.transfer.decisions.gain.covered).toBe(1);
  expect(r.back.transfer.delivery.gain.covered).toBe(0);
  expect(r.back.transfer.touched).toBe(3);
  expect(r.back.transfer.gaps).toBe(2);
  expect(r.first.transfer.gaps).toBe(2);
  expect(evolutionStudy({ ...trial, refs: [] }).back.transfer.all.gain.project.unknown).toBe(1);
  expect(evolutionStudy({ ...trial, deny: new Set(['1:p']) }).back.transfer.all.gain.covered).toBe(0);
});
it('requires independent earlier and available project proposals at first pass and rejects competing backfill', () => {
  const early = [{ meeting: '0', scope: 'p' }];
  const trial = {
    ...batch(),
    ...grade,
    isolated: [...early, { meeting: '2', scope: 'q' }],
    base: { first: early, back: [] },
  };
  const r = evolutionStudy(trial);
  expect(r.first.transfer.all.gain.project.hit).toBe(1);
  expect(r.back.transfer.all.gain.covered).toBe(0);
  expect(r.back.transfer.all.competing).toBe(1);
  expect(evolutionStudy({ ...trial, base: { first: [], back: [] } }).first.transfer.all.gain.covered).toBe(0);
});

it('checks each evolution quote inside one original visible speech segment', () => {
  function paths(body: string, turns: number[]) {
    const x = batch();
    x.docs = [docs[0], { ...docs[1], text: body }];
    x.edges = [{ ...edges[0], turns }];
    return evolutionGraph(x, false);
  }
  const speech = '🟢 说话人1 [00:00:01] ';
  const header = 'Get达人\n\n📑 智能总结\n\n' + text[1] + '\n\n原文\n\n';
  expect(paths('说明\n\n<!--\n\n' + text[1] + '\n\n-->', [3])).toEqual([]);
  expect(paths('说明\n\n<!--' + text[1], [2])).toEqual([]);
  expect(paths('保留代理制\n\n并指定首批城市', [1, 2])).toEqual([]);
  expect(paths(header + speech + '讨论预算', [3])).toEqual([]);
  expect(paths(header + speech + text[1], [5])).toHaveLength(1);
  expect(paths(header + speech + text[1], [3, 5])).toEqual([]);
  expect(paths(text[1] + '。\n\n' + text[1] + '！', [1, 2])).toEqual([]);
  expect(paths('<!--内部提示-->\n\n' + text[1], [2])).toHaveLength(1);
});

function followups() {
  const input = batch();
  input.nodes = [...input.nodes, { ...nodes[0], key: 'mn.decision:other' }];
  input.edges = [
    { ...edges[0] },
    { ...edges[1], to: nodes[0].key },
    { ...edge(3, 'reaffirms'), to: 'mn.decision:other' },
  ];
  const base = [
    { meeting: '0', scope: 'p' },
    { meeting: '1', scope: 'p' },
    { meeting: '3', scope: 'q' },
  ];
  const runs = docs.map((d) => ({
    workspace,
    meeting: d.id,
    runId: d.id,
    at: d.when,
    first: true,
    last: true,
  }));
  const evidence = {
    texts: new Map(docs.map((d) => [d.id, { ...d }])),
    runs,
    facts: [],
    endpoints: [],
    evolution: { nodes: input.nodes, edges: input.edges, days: new Map(docs.map((d) => [d.id, d.day])) },
  };
  const replay = (deny: string[] = []) =>
    feedbackFreeReport(
      { workspace, docs: input.docs, catalog: grade.catalog, base: { first: base, back: base } },
      async () => ({ refs, deny: new Set(deny) }),
      evidence,
    );
  return { input, replay, runs, evidence, base };
}

it('contrasts two followups to an identical decision with unrelated decisions from that very meeting', async () => {
  const { replay, input, runs } = followups();
  const r = await replay();
  expect(r.back.earliest.covered).toBe(3);
  expect(r.back.followups).toMatchObject({
    direct: { targets: 1, project: { different: 1 } },
    same: { targets: 1, project: { different: 1 } },
    other: { targets: 1, project: { hit: 1 } },
    both: 1,
    paired: { neither: 1 },
  });
  expect(r.first.followups?.same.targets).toBe(1);
  expect(r.first.followups?.other.targets).toBe(0);
  expect((await replay(['2:p'])).back.followups?.same.project.veto).toBe(1);
  runs[1].at = '3';
  expect((await replay()).first.followups?.same.targets).toBe(0);
  input.edges[1].at = '4';
  expect((await replay()).first.followups?.direct.targets).toBe(0);
  input.edges.push({ ...input.edges[2], id: 'e4', to: nodes[0].key });
  expect((await replay()).back.followups).toMatchObject({
    same: { project: { competing: 1 } },
    other: { targets: 0 },
  });
});

it('can compare two reports on a commitment without using a duplicate upload as a witness', async () => {
  const { replay, input } = followups();
  input.nodes[0] = { ...nodes[0], key: 'mn.commitment:x' };
  for (const e of input.edges.slice(0, 2)) {
    e.from = 'mn.meeting:' + e.meeting;
    e.to = input.nodes[0].key;
    e.rel = e.meeting === '1' ? 'progresses' : 'completes';
  }
  expect((await replay()).back.followups).toMatchObject({ same: { targets: 1 }, other: { targets: 0 } });
  input.docs = input.docs.map((d) => ({ ...d, family: d.id === '1' ? '0' : d.id }));
  expect((await replay()).back.followups?.same.targets).toBe(0);
});

it('excludes a copied followup even when it also reports on a different old item', async () => {
  const { replay, input, evidence } = followups();
  evidence.texts.get('3')!.text += '。' + text[2];
  input.edges.push({ ...input.edges[2], id: 'e4', to: nodes[0].key, quote: text[2] });
  expect((await replay()).back.followups).toMatchObject({ same: { targets: 1 }, other: { targets: 0 } });
});

it('accepts a later-updated direct relation only through the matching first analysis snapshot', async () => {
  const { replay, input, evidence } = followups();
  const edge = input.edges[1];
  edge.at = '8';
  const saved = {
    ...edge,
    created: '3',
    sourceCreated: '3',
    targetCreated: '1',
    firstAt: '3',
    prior: '0',
    stored: true,
    matched: true,
    assigned: false,
    sameRun: true,
  };
  Object.assign(evidence.evolution, { versions: [saved] });
  expect((await replay()).first.followups?.same.targets).toBe(1);
  saved.matched = false;
  expect((await replay()).first.followups?.same.targets).toBe(0);
  expect((await replay()).back.followups?.same.targets).toBe(1);
});

it('counts independent old items separately from reciprocal followup meetings', async () => {
  const { replay, input, base } = followups();
  input.edges[2].to = nodes[0].key;
  // One uncovered target and two peers point at one decision.
  expect((await replay()).back.followups?.origins).toEqual({ decisions: 1, commitments: 0, pairs: 2 });
  base.splice(1, 1);
  const r = (await replay()).back.followups!;
  expect(r.same.targets).toBe(2);
  expect(r.origins).toEqual({ decisions: 1, commitments: 0, pairs: 3 });
});
