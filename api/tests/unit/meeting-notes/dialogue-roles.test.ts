import { it, expect, vi } from 'vitest';
import { dialogueRoles, resolveRoles } from '../../../experiments/scope/models/dialogueRoles.js';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
const lines = [
  '青峰水务要求补交泵站图纸',
  '我周五会把泵站图纸补交过去',
  '下面转到另一件事',
  '请人事部整理保险名单',
];
const text = lines.join('\n\n');
const turns = buildStage0({ content: text }).turns;
const nodes = [1, 3].map((i) => ({
  key: 'node' + i,
  sourceText: lines[i],
  text: lines[i],
  quote: lines[i],
  kind: 'mn.commitment',
  originalAction: true,
}));
const doc = {
  workspace: 'w',
  id: 'm',
  when: '2',
  text,
  title: '',
  goals: [],
  nodes,
  links: new Set<string>(),
};
const anchors = nodes.map((n) => ({
  workspace: 'w',
  meeting: 'm',
  key: n.key,
  turns: [turns.find((t) => t.text.includes(n.quote))!.n],
}));
const claim = {
  workspaceId: 'w',
  meetingId: 'm',
  sourceId: 'fact',
  name: '青峰水务',
  kind: 'client' as const,
};
const judge = vi.fn(async (_xs: unknown[], mode: string) => (mode === 'dialogue' ? ['A'] : ['Y', 'N']));
const run = (j: Parameters<typeof dialogueRoles>[5] = judge) =>
  dialogueRoles('w', [doc], anchors, [claim], [], j);
it('links the prior request to this delivery only when the unrelated action fails', async () => {
  const r = await run();
  expect(r.links).toMatchObject([{ meeting: 'm', key: 'node1', adjacent: true, role: 'A', verified: true }]);
  expect(JSON.stringify(judge.mock.calls[0][0])).toContain(lines[0]);
  expect(JSON.stringify(judge.mock.calls[1][0])).toContain(lines[3]);
  expect(JSON.stringify(r)).not.toContain(lines[1]);
});
it('rejects an insensitive model, a missing alternative, and a mismatched entity type', async () => {
  expect(
    (await run(vi.fn(async (_, mode) => (mode === 'dialogue' ? ['A'] : ['Y', 'Y'])))).links[0].verified,
  ).toBe(false);
  expect(
    (await dialogueRoles('w', [{ ...doc, nodes: nodes.slice(0, 1) }], anchors, [claim], [], judge)).links[0]
      .verified,
  ).toBe(false);
  expect((await run(vi.fn(async () => ['C']))).links).toHaveLength(0);
});
it('requires workspace, original quote anchor, unambiguous and safe subject', async () => {
  const j = vi.fn();
  for (const s of [
    { ...claim, workspaceId: 'x' },
    { ...claim, meetingId: 'x' },
  ]) {
    await dialogueRoles('w', [doc], anchors, [s], [], j);
  }
  await dialogueRoles('w', [{ ...doc, workspace: 'x' }], anchors, [claim], [], j);
  await dialogueRoles(
    'w',
    [doc],
    anchors.map((a) => ({ ...a, workspace: 'x' })),
    [claim],
    [],
    j,
  );
  await dialogueRoles(
    'w',
    [doc],
    anchors.map((a) => ({ ...a, turns: [1] })),
    [claim],
    [],
    j,
  );
  await dialogueRoles('w', [doc], anchors, [claim], [claim.name], j);
  await dialogueRoles('w', [doc], anchors, [claim, { ...claim, kind: 'project' }], [], j);
  await dialogueRoles(
    'w',
    [{ ...doc, nodes: nodes.map((n) => ({ ...n, originalAction: false })) }],
    anchors,
    [claim],
    [],
    j,
  );
  expect(j).not.toHaveBeenCalled();
});
it('fails closed on partial model outputs', async () => {
  await expect(run(vi.fn(async () => []))).rejects.toThrow(/count/);
  await expect(run(vi.fn(async () => ['A']))).rejects.toThrow(/count/);
});
it('forbids late names, unversioned aliases at arrival, ambiguity, exclusions and foreign evidence', async () => {
  const { links } = await run();
  const s = { id: 's', status: 'active', kind: claim.kind, name: claim.name, createdAt: '1' };
  const bind = (scopes: (typeof s)[], first = true, deny = new Set<string>(), ws = 'w') =>
    resolveRoles(ws, links, scopes, first, deny);
  expect(bind([s])).toHaveLength(1);
  expect(bind([{ ...s, createdAt: '2' }])).toEqual([]);
  expect(bind([{ ...s, createdAt: '2' }], false)).toHaveLength(1);
  const alias = { ...s, name: '青峰公司', aliases: [s.name] };
  expect(bind([alias])).toEqual([]);
  expect(bind([alias], false)).toHaveLength(1);
  expect(bind([s, { ...s, id: 'other' }])).toEqual([]);
  expect(bind([s], true, new Set(['m:s']))).toEqual([]);
  expect(bind([s], true, new Set(), 'x')).toEqual([]);
  expect(bind([{ ...s, status: 'blocked' }])).toEqual([]);
});

it('reports additions and disagreement by meeting without exposing evidence or counting existing coverage', async () => {
  const { dialogueReport } = await import('../../../experiments/scope/meeting-dialogue.js');
  const evidence = await run();
  const catalog = [{ id: 's', status: 'active', kind: claim.kind, name: claim.name, createdAt: '1' }];
  const links = evidence.links;
  const repeated = { ...evidence, links: [...links, ...links] };
  const frozen = { eligible: 0, pairs: 0, first: [], back: [] };
  const audit = (scopeId?: string) =>
    dialogueReport(
      'w',
      [doc],
      catalog,
      new Set(),
      repeated,
      frozen,
      { first: new Set(), back: new Set(['m']) },
      scopeId ? [{ meetingId: 'm', kind: claim.kind, scopeId }] : [],
      ['m'],
    );
  expect(audit('s').first).toMatchObject({
    simulated: 1,
    adjacentOnly: 1,
    added: { meetings: 1, client: { hit: 1 } },
    heldAdded: { meetings: 1 },
  });
  expect(audit('other').first.added.client.conflict).toBe(1);
  expect(audit().first.added.client.unknown).toBe(1);
  expect(audit().back.added.meetings).toBe(0);
  expect(JSON.stringify(audit())).not.toContain('青峰');
});
it('never equates serving the same client with the same project or reverses roles', async () => {
  const { dialogueReport } = await import('../../../experiments/scope/meeting-dialogue.js');
  const evidence = await run();
  const l = evidence.links[0];
  const pair = {
    workspace: 'w',
    meeting: 'm',
    prior: 'p',
    family: 'm',
    sourceFamily: 'p',
    when: '2',
    sourceTime: '1',
    nodes: [l.key, 'k'],
    concordant: true,
    common: 1,
    sharedOwner: false,
    agreed: true,
  };
  const refs = ['m', 'p'].map((id) => ({ meetingId: id, kind: 'project', scopeId: id }));
  const check = (role: string, key = 'k') =>
    dialogueReport(
      'w',
      [doc, { id: 'p' }],
      [],
      new Set(),
      { ...evidence, links: [l, { ...l, meeting: 'p', role, key }] },
      { eligible: 2, pairs: 1, first: [pair], back: [] },
      { first: new Set(), back: new Set() },
      refs,
      [],
    ).first.pairs;
  expect(check('A').agree.conflict).toBe(1);
  expect(check('B').missing.total).toBe(1);
  expect(check('A', 'other').missing.total).toBe(1);
});
it('keeps a separate set of backfilled meetings and respects explicit exclusions', async () => {
  const { arrivalCatalog } = await import('../../../scripts/knowledge/meeting-arrival.js');
  const input = ['1', '2'].map((id) => ({
    id,
    date: null,
    ingestedAt: id,
    names: [],
    title: '青岚改造项目周会',
    text: '项目名称：青岚改造项目。' + id,
  }));
  const later = [
    { id: 'p', name: '青岚改造项目', kind: 'project' as const, status: 'active', createdAt: '3' },
  ];
  const coverage = { first: new Set<string>(), back: new Set<string>() };
  const result = arrivalCatalog(
    'w',
    input,
    later,
    [],
    new Map(),
    new Set(['2:p']),
    [],
    () => false,
    coverage,
  );
  expect(result.covered).toBe(0);
  expect(coverage.first.size).toBe(0);
  expect([...coverage.back]).toEqual(['1']);
});

it('bounds each missing meeting once even when every unreviewed candidate is presumed correct', async () => {
  const { dialogueReach } = await import('../../../experiments/scope/models/dialogueRoles.js');
  const s = { id: 's', status: 'active', kind: claim.kind, name: claim.name, createdAt: '3' };
  const test = (scopes: (typeof s)[], deny = new Set<string>()) =>
    dialogueReach('w', [doc], anchors, [claim, claim], [], scopes, deny, {
      first: new Set<string>(),
      back: new Set<string>(),
    });
  expect(test([s]).first).toMatchObject({ baseline: 0, subject: 1, window: 1, available: 0, ceiling: 0 });
  expect(test([s]).back).toMatchObject({
    baseline: 0,
    subject: 1,
    window: 1,
    available: 1,
    ceiling: 1,
    project: 0,
  });
  expect(test([s], new Set(['m:s'])).back.ceiling).toBe(0);
  expect(test([]).back).toMatchObject({ available: 0, ceiling: 0 });
});

it('separates repeatable subject candidates from resolved IDs and ignores duplicate sources or later witnesses', async () => {
  const { dialogueReach } = await import('../../../experiments/scope/models/dialogueRoles.js');
  const reach = (family: string, when: string) =>
    dialogueReach(
      'w',
      [
        { ...doc, family: 'home' },
        { ...doc, id: 'p', family, when, text: doc.text + '。补充' },
      ],
      [...anchors, ...anchors.map((a) => ({ ...a, meeting: 'p' }))],
      [claim, { ...claim, meetingId: 'p' }],
      [],
      [],
      new Set(),
      { first: new Set(['p']), back: new Set(['p']) },
    );
  expect(reach('home', '1').first.repeated).toBe(0);
  expect(reach('other', '2').first.repeated).toBe(0);
  expect(reach('other', '3').first.repeated).toBe(0);
  expect(reach('other', '3').back.repeated).toBe(1);
  expect(reach('other', '1').first).toMatchObject({ repeated: 1, available: 0, ceiling: 1 });
});

it('distinguishes a single project mention from an exact project hit without using the reference for retrieval', async () => {
  const { reachReport: dialogueReach } = await import('../../../experiments/scope/meeting-dialogue.js');
  const p = { id: 's', status: 'active', kind: 'project' as const, name: '青峰水务', createdAt: '1' };
  const check = (scopes: (typeof p)[], scopeId?: string) =>
    dialogueReach(
      'w',
      [doc],
      anchors,
      [],
      [],
      scopes,
      new Set(),
      { first: new Set(), back: new Set() },
      scopeId ? [{ kind: 'project', scopeId, meetingId: 'm' }] : [],
    ).first;
  expect(check([p], 's')).toMatchObject({ anyMention: 1, available: 0, mention: { one: 1, hit: 1, top: 1 } });
  expect(check([p], 'other').mention.conflict).toBe(1);
  const other = { ...p, id: 'other', name: '翠山工程' };
  expect(check([p, { ...other, createdAt: '2' }], 'other').mention.conflictLate).toBe(1);
  expect(check([p, other], 'other').mention.conflictAvailable).toBe(1);
  expect(check([p]).mention.unknown).toBe(1);
  expect(check([p, { ...p, id: 'q', name: '泵站图纸' }], 's').mention).toMatchObject({
    many: 1,
    one: 0,
    hit: 0,
  });
});
