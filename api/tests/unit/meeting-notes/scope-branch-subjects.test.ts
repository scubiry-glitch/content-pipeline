import { it, expect, vi } from 'vitest';
import {
  branchSubjects,
  type SubjectInput,
} from '../../../src/modules/meeting-notes/scope/branchSubjects.js';
import { branchStudy, readReservations } from '../../../scripts/knowledge/meeting-branch-subjects.js';
const workspace = 'w',
  name = '石桥工坊';
const docs = ['委托石桥工坊设计展台', '石桥工坊确认展台草案', '石桥工坊负责安装灯具'].map((text, i) => {
  const id = String(i),
    key = 'mn.decision:' + id;
  return {
    id,
    workspace,
    when: String(i + 1),
    day: '2026-01-0' + (i + 1),
    text,
    nodes: [{ key, kind: 'mn.decision', quote: text, originalAction: true, text, sourceText: text }],
  };
});
const facts = docs.map((d) => ({
  workspaceId: workspace,
  meetingId: d.id,
  createdAt: d.when,
  id: 'f' + d.id,
  name,
  entity: 'e',
  entityType: 'company' as const,
  side: 'subject' as const,
  quote: d.text,
  turns: [1],
}));
const anchors = docs.map((d) => ({ workspace, meeting: d.id, at: d.when, key: d.nodes[0].key, turns: [1] }));
const runs = new Map(docs.map((d) => [d.id, d.when]));
const catalog = [{ workspace, id: 'c', name, kind: 'client' as const, status: 'active', createdAt: '0' }];
const input: SubjectInput = {
  workspace,
  docs,
  anchors,
  facts,
  runs,
  catalog,
  deny: new Set(),
  reservations: [],
};
const graph = {
  workspace,
  docs,
  runs,
  nodes: anchors,
  edges: docs.slice(1).map((d) => ({
    workspace,
    meeting: d.id,
    id: d.id,
    at: d.when,
    from: d.nodes[0].key,
    to: anchors[0].key,
    rel: 'based_on',
    quote: d.text,
    turns: [1],
  })),
};
const study = (patch: Partial<SubjectInput> = {}) =>
  branchStudy({ ...input, ...patch }, graph, { first: [], back: [] }, []);
it('requires an earlier independent witness for first use and can revisit the original later', () => {
  const r = branchSubjects(input);
  expect(r.first.action).toEqual(['1', '2'].map((meeting) => ({ meeting, scope: 'c' })));
  expect(r.back.action).toHaveLength(3);
  expect(branchSubjects({ ...input, catalog: [] }).back.action[0]).toEqual({
    meeting: '0',
    kind: 'client',
    name,
  });
  expect(branchSubjects({ ...input, catalog: [{ ...catalog[0], createdAt: '5' }] }).first.action).toEqual([]);
});
const extra = '石桥工坊正式签发施工图';
const actorSample: SubjectInput = {
  ...input,
  docs: docs.slice(0, 2).map((d, i) => (i ? { ...d, text: d.text + '\n\n' + extra } : d)),
  facts: [...facts.slice(0, 2), { ...facts[1], id: 'g', quote: extra, turns: [2] }],
};
it('tests two local subject statements against independent history before directory creation', () => {
  const sample = { ...actorSample, catalog: [{ ...catalog[0], createdAt: '3' }] };
  const r = branchSubjects(sample);
  expect(r.first.repeatedActor).toEqual([{ meeting: '1', kind: 'client', name }]);
  expect(r.back.repeatedActor).toEqual([{ meeting: '1', scope: 'c' }]);
  expect(r.first.actor).toHaveLength(1);
  expect(r.back.actor).toHaveLength(2);
  expect(r.back.repeatedObject).toHaveLength(0);
  expect(r.back.repeatedBoth).toHaveLength(0);
  expect(branchSubjects({ ...sample, catalog: [] }).first.repeatedActor).toEqual(r.first.repeatedActor);
});
it('separates objects from subjects and requires both independent meetings and new speech', () => {
  const objects = actorSample.facts.map((f) => ({ ...f, side: 'object' as const }));
  const r = branchSubjects({ ...actorSample, facts: objects });
  expect(r.first.repeatedObject).toHaveLength(1);
  expect(r.first.repeatedActor).toHaveLength(0);
  const d = actorSample.docs[1];
  const sameTurn = { ...d, text: d.text.replace('\n\n', '，') };
  expect(
    branchSubjects({
      ...actorSample,
      docs: [docs[0], sameTurn],
      facts: actorSample.facts.map((f) => ({ ...f, turns: [1] })),
    }).first.repeatedActor,
  ).toEqual([]);
  for (const patch of [
    { createdAt: '3' },
    { createdAt: '' },
    { id: 'f1' },
    { side: 'object' as const },
    { quote: docs[1].text },
    { workspaceId: 'other' },
  ]) {
    const xs = actorSample.facts.map((f) => (f.id === 'g' ? { ...f, ...patch } : f));
    expect(branchSubjects({ ...actorSample, facts: xs }).first.repeatedActor).toEqual([]);
  }
});
it('never allows future directory IDs, exclusions, copies or links from another workspace to sponsor an actor', () => {
  for (const patch of [
    { deny: new Set(['0:c']) },
    { deny: new Set(['1:c']) },
    { reservations: [{ name, owner: null }] },
    { docs: actorSample.docs.map((d) => ({ ...d, family: 'one' })) },
    { runs: new Map() },
    { docs: actorSample.docs.map((d) => ({ ...d, when: '2' })) },
  ]) {
    expect(branchSubjects({ ...actorSample, ...patch }).first.repeatedActor).toEqual([]);
  }
});
it('scores later exact identities separately from actual first IDs and reports missing references', () => {
  const sample = { ...actorSample, catalog: [{ ...catalog[0], createdAt: '3' }] };
  const run = (refs: Parameters<typeof branchStudy>[3]) =>
    branchStudy(sample, graph, { first: [], back: [] }, refs).first.repeatedActor;
  const row = run([{ meetingId: '1', kind: 'client', scopeId: 'c' }]);
  expect(row.gain.client).toMatchObject({ novel: 1, hit: 0 });
  expect(row.later).toEqual({ hit: 1, conflict: 0, unknown: 0, unresolved: 0 });
  expect(run([]).later.unknown).toBe(1);
  expect(JSON.stringify(row)).not.toContain(name);
});
it('never promotes a late fact or a late action to first evidence', () => {
  for (const patch of [
    { facts: facts.map((f) => ({ ...f, createdAt: '4' })) },
    { anchors: anchors.map((a) => ({ ...a, at: '4' })) },
    { runs: new Map() },
  ]) {
    const r = branchSubjects({ ...input, ...patch });
    expect(r.first.action).toEqual([]);
    expect(r.back.action).toHaveLength(3);
  }
});
it('blocks aliases of renamed scopes, person homonyms, duplicate families and foreign sources', () => {
  for (const patch of [
    { reservations: [{ name, owner: null }] },
    { reservations: [{ name, owner: 'other' }] },
    {
      catalog: [{ ...catalog[0], name: '新石桥工坊', aliases: [name] }],
      reservations: [{ name, owner: 'c' }],
    },
    { catalog: [{ ...catalog[0], status: 'archived' }] },
    { docs: docs.map((d) => ({ ...d, family: 'same' })) },
    { facts: facts.map((f) => ({ ...f, workspaceId: 'z' })) },
    { facts: facts.map((f) => ({ ...f, turns: [2] })) },
    { facts: facts.map((f, i) => ({ ...f, entity: 'e' + i })) },
    { catalog: [{ ...catalog[0], entityId: 'other' }] },
  ])
    expect(branchSubjects({ ...input, ...patch }).back.mention).toEqual([]);
});
it('does not let a rejected meeting witness the same assignment elsewhere', () => {
  const r = branchSubjects({ ...input, deny: new Set(['0:c', '1:c']) });
  expect(r.back.mention).toEqual([]);
});
it('keeps an object distinct from the grammatical subject and anchors each branch to its specific decision', () => {
  const flip = facts.map((f, i) => (i === 1 ? { ...f, side: 'object' as const } : f));
  expect(study({ facts: flip }).paths.forks).toMatchObject({
    total: 2,
    shared: 2,
    action: 2,
    changedSide: 1,
  });
  const altered = docs.map((d, i) =>
    i !== 2 ? d : { ...d, nodes: [{ ...d.nodes[0], key: 'mn.decision:other' }] },
  );
  const result = study({
    docs: altered,
    anchors: anchors.map((a, i) => ({ ...a, key: altered[i].nodes[0].key })),
  });
  expect(result.paths.forks).toMatchObject({ total: 2, shared: 2, action: 1 });
});
it('uses different original statements and only counts grounded actions, never summary substitutes', () => {
  for (const patch of [
    { anchors: [] },
    { anchors: anchors.map((a) => ({ ...a, workspace: 'z' })) },
    { docs: docs.map((d) => ({ ...d, nodes: d.nodes.map((n) => ({ ...n, originalAction: false })) })) },
  ]) {
    const r = branchSubjects({ ...input, ...patch });
    expect(r.back.mention).toHaveLength(3);
    expect(r.back.action).toEqual([]);
  }
  const r = branchSubjects({
    ...input,
    docs: docs.map((d, i) => ({ ...d, text: docs[0].text + '附注' + i })),
    facts: facts.map((f) => ({ ...f, quote: docs[0].text })),
  });
  expect(r.back.mention).toEqual([]);
});
it('reports only aggregate scores, reference disagreement and missing references separately', () => {
  const refs = [
    { meetingId: '0', kind: 'client', scopeId: 'c' },
    { meetingId: '1', kind: 'client', scopeId: 'd' },
  ];
  const r = branchStudy(
    { ...input, catalog: [...catalog, { ...catalog[0], name: '远山', id: 'd' }] },
    graph,
    { first: [], back: [] },
    refs,
  );
  expect(r.back.action.gain.client).toMatchObject({ hit: 1, conflict: 1, unknown: 1 });
  expect(JSON.stringify(r)).not.toContain(name);
});
it('guards registry names and aliases in the same workspace without classifying organizations as people', async () => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readReservations(db, workspace);
  const [sql, args] = db.query.mock.calls[0];
  expect(args).toEqual([workspace]);
  for (const s of [
    'a.workspace_id=$1',
    'e.workspace_id=$1',
    'kernel_registry_aliases',
    'mn_people',
    "metadata->>'is_person' IS DISTINCT FROM 'false'",
    "'merged'",
    "'rejected'",
  ])
    expect(sql).toContain(s);
});

it('audits explicit about edges even when the Stage 3 fact was extracted in a different turn', () => {
  const extra = '石桥工坊计划进行巡展活动';
  const extended = docs.map((d) => ({ ...d, text: d.text + '\n\n' + extra + d.id }));
  const about = anchors.map((a, i) => ({ ...a, entity: 'e', quote: docs[i].text }));
  const next = {
    ...input,
    docs: extended,
    about,
    facts: facts.map((f, i) => ({ ...f, quote: extra + i, turns: [2] })),
  };
  const r = branchSubjects(next);
  expect(r.first.linked).toHaveLength(2);
  expect(r.first.action).toHaveLength(0);
  expect(study(next).paths.forks).toMatchObject({ linked: 2, action: 0 });
  for (const patch of [
    { workspace: 'z' },
    { key: 'mn.decision:z' },
    { turns: [2] },
    { quote: '不存在的引用内容' },
    { entity: 'other' },
  ])
    expect(branchSubjects({ ...next, about: about.map((a) => ({ ...a, ...patch })) }).back.linked).toEqual(
      [],
    );
  const later = branchSubjects({ ...next, about: about.map((a) => ({ ...a, at: '9' })) });
  expect(later.first.linked).toEqual([]);
  expect(later.back.linked).toHaveLength(3);
});
it('requires active, visible local evidence for the Stage 1 about relation', async () => {
  const { readAbout } = await import('../../../scripts/knowledge/meeting-branch-subjects.js');
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readAbout(db, workspace, []);
  expect(db.query).not.toHaveBeenCalled();
  await readAbout(db, workspace, ['0']);
  const [sql, args] = db.query.mock.calls[0];
  expect(args).toEqual([workspace, ['0']]);
  for (const x of [
    'a.workspace_id=$1',
    'r.workspace_id=$1',
    "r.status='active'",
    "r.rel='about'",
    "r.layer='L1'",
    "r.dst_type='content.entity'",
    'a.is_hidden IS NOT TRUE',
    'greatest(r.created_at,r.updated_at)',
  ])
    expect(sql).toContain(x);
});

it('combines different grounds at opposite ends only for the same entity on the actual decision', () => {
  const text = '石桥工坊启动新的设计步骤';
  const changed = docs.map((d, i) => (i ? d : { ...d, text: d.text + '\n\n' + text }));
  const next = {
    ...input,
    docs: changed,
    about: [{ ...anchors[0], entity: 'e', quote: docs[0].text }],
    facts: facts.slice(0, 2).map((f, i) => (i ? f : { ...f, turns: [2], quote: text })),
  };
  const r = branchSubjects(next);
  expect(r.first.action).toHaveLength(0);
  expect(r.first.linked).toHaveLength(0);
  expect(r.first.combined).toHaveLength(1);
  expect(study(next).paths.forks).toMatchObject({ combined: 1, action: 0, linked: 0 });
  expect(study({ ...next, about: [] }).paths.forks.combined).toBe(0);
});

it('keeps a later homonym out of first selection and rejects the ambiguity in backfill', () => {
  const f = { ...facts[2], entity: 'homonym' };
  const r = branchSubjects({ ...input, facts: [...facts.slice(0, 2), f] });
  expect(r.first.direct).toEqual([{ meeting: '1', scope: 'c' }]);
  expect(r.back.direct).toEqual([]);
});
it('does not accept a competing project or let a later layer displace a previous selection', () => {
  const catalog = [
    { workspace, id: 'p', kind: 'project' as const, name, status: 'active', createdAt: '0' },
    { workspace, id: 'q', kind: 'project' as const, name: '南广场', status: 'active', createdAt: '0' },
  ];
  const next = { ...input, facts: facts.map((f) => ({ ...f, entityType: 'project' as const })), catalog };
  const ref = [{ meetingId: '1', kind: 'project', scopeId: 'q' }];
  const r = branchStudy(next, graph, { first: [{ meeting: '1', scope: 'q' }], back: [] }, ref);
  expect(r.first.combined.total.project).toMatchObject({ hit: 1, conflict: 0, unknown: 1 });
  expect(r.back.combined.total.project).toMatchObject({ hit: 0, conflict: 1, unknown: 2 });
});

it('bounds delivery coverage independently of labels and keeps ungrounded actions out', () => {
  const result = study({
    facts: [facts[1], { ...facts[2], createdAt: '5' }],
    anchors: [anchors[0], { ...anchors[1], at: '4' }, { ...anchors[2], turns: [5] }],
  });
  expect(result.opportunity.first).toMatchObject({ action: 1, withAction: 1, withEither: 2 });
  expect(result.opportunity.back).toMatchObject({ action: 2, withAction: 2, withEither: 3 });
  expect(result.first.combined.total.covered).toBe(0);
});
