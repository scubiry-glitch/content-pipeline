import { arrivalCatalog } from '../../../scripts/knowledge/meeting-arrival.js';
import type { Proposal } from '../../../scripts/knowledge/meeting-stack.js';
import { it, expect, vi } from 'vitest';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { runStage1 } from '../../../src/modules/meeting-notes/runs/staged/stage1.js';
import {
  snapshotMandates,
  restoreMandates,
} from '../../../src/modules/meeting-notes/runs/staged/stageMandates.js';
import {
  deliveryScopes,
  type DeliveryIndex,
} from '../../../src/modules/meeting-notes/scope/deliveryScopes.js';
import type { DeliveryPolicy } from '../../../src/modules/meeting-notes/scope/deliveryGrowth.js';
import { planTags } from '../../../src/modules/meeting-notes/scope/autoScope.js';

const workspace = 'w',
  project = '潮生工程',
  issuer = '青鸟社';
const policy: DeliveryPolicy = {
  workspace,
  families: new Map<string, string>(),
  manualProjects: new Map<string, string>(),
  deny: new Set<string>(),
  reservations: [],
};
function fixture(id: string, deliverable: string, name?: string) {
  const action = '本周制作' + deliverable + '第' + id + '版';
  const context = {
    commissioner: { turn: 3, value: issuer, quote: issuer + '委托制作' + deliverable },
    objective: { turn: 4, value: '复原南馆潮汐过程', quote: deliverable + '用于复原南馆潮汐过程' },
    acceptance: { turn: 5, value: '误差小于三秒', quote: deliverable + '要求误差小于三秒' },
  };
  const quote = (name ?? '本批') + '确定交付' + deliverable + '版本' + id;
  const content = [action, quote, ...Object.values(context).map((c) => c.quote)].join('\n\n');
  return { id, action, content, mandate: { turn: 2, quote, deliverable, project: name, context } };
}
const examples = [
  fixture('1', '水位图板', project),
  fixture('2', '灯光模型', project),
  fixture('3', '定时装置'),
];
async function freeze(f = examples[0], proof: unknown = f.mandate, end = 5) {
  const stage = buildStage0({ content: f.content });
  stage.segments[0].toTurn = end;
  const completeWithSystem = vi.fn().mockResolvedValue(
    JSON.stringify({
      commitments: [{ localId: 'C1', text: f.action, quote: f.action, anchorTurns: [1], mandate: proof }],
    }),
  );
  const r = await runStage1({ llm: { completeWithSystem, complete: vi.fn() } } as any, {
    title: '',
    stage0: stage,
  });
  expect(completeWithSystem).toHaveBeenCalledTimes(1);
  expect(r.skeleton.commitments).toHaveLength(1);
  expect(r.skeleton.commitments[0]).not.toHaveProperty('mandate');
  const ctx = { workspace, meeting: f.id };
  const saved = snapshotMandates(ctx, stage, r.mandates, r.skeleton, {
    C01: { type: 'mn.commitment', id: f.id },
  });
  const key = 'mn.commitment:' + f.id;
  const nodes = [{ kind: 'mn.commitment', key, quote: f.action, sourceText: f.action, originalAction: true }];
  const restore = (raw: unknown = saved) => restoreMandates(ctx, stage, raw, nodes);
  const d = { workspace, id: f.id, when: f.id, text: f.content, nodes };
  const run = { ...ctx, first: true, last: true, at: f.id + 'a', snapshot: saved };
  const proofIndex = deliveryScopes(workspace, [d], [run], [{ ...ctx, key, turns: [1], at: f.id }], true);
  return { saved, restore, proofIndex, prompt: completeWithSystem.mock.calls[0][0] };
}
it('captures a multi-turn commission in one Stage call and stores offsets only', async () => {
  const { saved, restore, proofIndex, prompt } = await freeze();
  expect(prompt).toContain('commissioner');
  expect(saved.version).toBe(2);
  expect(restore()[0]).toMatchObject(examples[0].mandate);
  for (const value of [issuer, project, '误差小于三秒', '复原南馆潮汐过程', '水位图板'])
    expect(JSON.stringify(saved)).not.toContain(value);
  expect(proofIndex.get('1')?.clients).toContain(issuer);
  expect(proofIndex.get('1')?.proofs?.[0].context).toEqual(examples[0].mandate.context);
});
it('rejects wrong turns, forged conditions, unrelated deliverables, overlapping spans and partial contexts', async () => {
  const f = examples[0],
    m = f.mandate,
    c = m.context;
  for (const context of [
    { ...c, objective: { ...c.objective, turn: 3 } },
    { ...c, acceptance: { ...c.acceptance, value: '误差五秒' } },
    { ...c, commissioner: { ...c.commissioner, value: m.deliverable } },
    { ...c, acceptance: undefined },
  ]) {
    expect((await freeze(f, { ...m, context })).saved.items).toEqual([]);
  }
  const changed = { ...f, content: f.content.replace(c.acceptance.quote, '另一批道具要求误差小于三秒') };
  expect(
    (
      await freeze(changed, {
        ...m,
        context: { ...c, acceptance: { ...c.acceptance, quote: '另一批道具要求误差小于三秒' } },
      })
    ).saved.items,
  ).toEqual([]);
  expect((await freeze(f, m, 4)).saved.items).toEqual([]);
});
it('rechecks offsets and snapshot versions without downgrading a v2 item into a v1 vote', async () => {
  const { saved, restore } = await freeze();
  expect(saved.items).toHaveLength(1);
  expect(restore({ ...saved, version: 1 })).toHaveLength(0);
  const copy = JSON.parse(JSON.stringify(saved));
  copy.items[0].context.acceptance.value[0]++;
  expect(restore(copy)).toHaveLength(0);
  delete copy.items[0].context;
  expect(restore(copy)).toHaveLength(0);
  const { context, ...legacy } = examples[0].mandate;
  const old = await freeze(examples[0], legacy);
  expect(old.saved.version).toBe(1);
  expect(old.restore()).toHaveLength(1);
});
async function classify(ex = examples, config = policy, catalog: Parameters<typeof planTags>[2] = []) {
  const docs = ex.map((d) => ({
    id: d.id,
    ingestedAt: d.id,
    date: null,
    title: '例会',
    text: d.content,
    names: [],
  }));
  const idx: DeliveryIndex = new Map();
  for (const e of ex) for (const [id, d] of (await freeze(e)).proofIndex) idx.set(id, d);
  return planTags(docs, [], catalog, [], new Map(), undefined, idx, config);
}
const selected = (tags: Awaited<ReturnType<typeof classify>>, kind = 'project') =>
  tags.find((t) => t.kind === kind)?.meetings;
it('forms a commissioning party and follows a single goal across different deliveries', async () => {
  const tags = await classify();
  expect(selected(tags)).toEqual(['1', '2', '3']);
  expect(selected(tags, 'client')).toEqual(['1', '2', '3']);
  expect(tags.find((t) => t.kind === 'client')?.name).toBe(issuer);
  expect(await classify([examples[0]])).toEqual([]);
});
it('cannot pass a competing project, shared rendition, manual decision or changed acceptance', async () => {
  expect(selected(await classify([...examples, fixture('4', '鸣响装置', '另一工程')]))).not.toContain('3');
  const same = await classify(examples, { ...policy, families: new Map([['2', '1']]) });
  expect(selected(same) ?? []).not.toContain('3');
  expect(
    selected(await classify(examples, { ...policy, manualProjects: new Map([['3', 'lock']]) })),
  ).not.toContain('3');
  const changed = structuredClone(examples);
  changed[2] = JSON.parse(JSON.stringify(changed[2]).replaceAll('误差小于三秒', '误差小于五秒'));
  expect(selected(await classify(changed))).not.toContain('3');
});

function revised(f: (typeof examples)[number], source: string, replacement: string): typeof f {
  return JSON.parse(JSON.stringify(f).replaceAll(source, replacement));
}
it('uses numeric acceptance thresholds as values without treating them as organization names', async () => {
  const numeric = examples.map((f) => revised(f, '误差小于三秒', '99.9%'));
  expect(selected(await classify(numeric))).toEqual(['1', '2', '3']);
  numeric[2] = revised(numeric[2], '99.9%', '99.8%');
  expect(selected(await classify(numeric))).toEqual(['1', '2']);
  expect((await freeze(revised(examples[0], '误差小于三秒', '....'))).proofIndex.size).toBe(0);
});
it('does not admit a commissioner from an excluded action or an example, even directly', async () => {
  for (const [from, to] of [
    ['本周制作', '仅提及本周制作'],
    ['确定交付', '只举例确定交付'],
    ['用于复原', '例如用于复原'],
  ]) {
    expect((await freeze(revised(examples[0], from, to))).proofIndex.size).toBe(0);
  }
});
it('rejects a commissioner equal to the project after normalization', async () => {
  const f = revised(revised(examples[0], project, 'BLUE'), issuer, 'Ｂｌｕｅ');
  expect((await freeze(f)).saved.items).toEqual([]);
});
it('cannot use two versions of one deliverable as evidence for a different product', async () => {
  expect(selected(await classify([examples[0], fixture('2', '水位图板', project), examples[2]]))).toEqual([
    '1',
    '2',
  ]);
  for (const [from, to] of [
    [issuer, '青松社'],
    ['南馆', '北馆'],
  ]) {
    expect(selected(await classify([...examples.slice(0, 2), revised(examples[2], from, to)]))).toEqual([
      '1',
      '2',
    ]);
  }
});
it('distinguishes earliest evidence from later corroboration', async () => {
  expect(selected(await classify(examples, { ...policy, cutoff: '2a' }))).toEqual(['1', '2']);
  const early = fixture('0', '定时装置');
  const ordered = [early, ...examples.slice(0, 2)];
  expect(selected(await classify(ordered, { ...policy, cutoff: '0a' }))).toBeUndefined();
  expect(selected(await classify(ordered))).toEqual(['0', '1', '2']);
});

function withParties(f: (typeof examples)[number], provider = '晨雀厂') {
  const quote = f.mandate.quote + '由' + provider + '供货给松河社';
  return {
    ...f,
    content: f.content.replace(f.mandate.quote, quote),
    mandate: { ...f.mandate, quote, provider, recipient: '松河社' },
  };
}
it('blocks a change of supplier on a common objective and keeps issuer distinct from supplier', async () => {
  const valid = examples.map((f) => withParties(f));
  expect(selected(await classify(valid))).toEqual(['1', '2', '3']);
  valid[2] = withParties(examples[2], '星空厂');
  expect(selected(await classify(valid))).toEqual(['1', '2']);
  expect((await freeze(withParties(examples[0], issuer))).saved.items).toEqual([]);
});
it('does not override conflicting acceptance by matching the same product and parties', async () => {
  const named = ['1', '2'].map((id) => withParties(fixture(id, '定时装置', project)));
  const target = withParties(examples[2]);
  expect(selected(await classify([...named, target]))).toEqual(['1', '2', '3']);
  expect(selected(await classify([...named, revised(target, '误差小于三秒', '误差小于五秒')]))).toEqual([
    '1',
    '2',
  ]);
});
it('cannot combine one legacy item match with one matching objective to fabricate agreement', async () => {
  const old = withParties(fixture('1', '定时装置', project));
  const legacy = JSON.parse(JSON.stringify(old));
  delete legacy.mandate.context;
  expect(selected(await classify([legacy, withParties(examples[1]), withParties(examples[2])]))).toEqual([
    '1',
    '2',
  ]);
});

const unlisted = [fixture('1', '水位图板'), fixture('2', '阶梯灯箱')];
const goal = '复原南馆潮汐过程';
const proposed = (tags: ReturnType<typeof planTags>) => tags.find((t) => t.kind === 'project');
it('creates a stable project from two independent products before anyone mentions its name', async () => {
  expect(proposed(await classify(unlisted.slice(0, 1)))).toBeUndefined();
  const tag = proposed(await classify(unlisted));
  expect(tag).toMatchObject({
    name: goal,
    deliveryOrigin: true,
    meetings: ['1', '2'],
    commissionKey: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(proposed(await classify([...unlisted].reverse()))).toEqual(tag);
  expect(proposed(await classify(unlisted, { ...policy, cutoff: '1a' }))).toBeUndefined();
  const catalog = [{ ...tag!, id: 'mine', status: 'active' }];
  expect(proposed(await classify([...unlisted, examples[2]], policy, catalog))).toMatchObject({
    id: 'mine',
    meetings: ['1', '2', '3'],
  });
  expect(
    proposed(await classify(unlisted, { ...policy, deny: new Set(['2:mine']) }, catalog)),
  ).toBeUndefined();
  for (const change of [
    { commissionKey: undefined },
    { commissionKey: 'other' },
    { name: '人工改名' },
    { status: 'archived' },
    { parentId: 'p' },
    { entityId: 'e' },
    { deliveryOrigin: false },
  ]) {
    expect(proposed(await classify(unlisted, policy, [{ ...catalog[0], ...change }]))).toBeUndefined();
  }
});
it('keeps private conditions out of the project name and refuses altered commissions or collisions', async () => {
  const base = proposed(await classify(unlisted))!;
  const other = unlisted.map((x) => revised(x, '三秒', '四秒'));
  expect(proposed(await classify(other))?.commissionKey).not.toEqual(base.commissionKey);
  expect(
    proposed(await classify(other, policy, [{ ...base, id: 'mine', status: 'active' }])),
  ).toBeUndefined();
  for (const list of [
    [...unlisted, revised(examples[2], '三秒', '四秒')],
    [...unlisted, revised(examples[2], issuer, '其他机构')],
    [withParties(unlisted[0]), withParties(unlisted[1], '新厂商')],
    [unlisted[0], fixture('2', '水位图板')],
    unlisted.map((x) => revised(x, goal, 'https://example.com')),
    unlisted.map((x) => revised(x, goal, '改进工作')),
  ])
    expect(proposed(await classify(list))).toBeUndefined();
  expect(proposed(await classify(unlisted, { ...policy, families: new Map([['2', '1']]) }))).toBeUndefined();
  expect(
    proposed(await classify(unlisted, { ...policy, manualProjects: new Map([['1', 'p']]) })),
  ).toBeUndefined();
  expect(
    proposed(
      await classify(unlisted, { ...policy, reservations: [{ name: goal, owner: null, person: true }] }),
    ),
  ).toBeUndefined();
});
it('suspends discovery on the first named witness and uses only the named route after corroboration', async () => {
  const first = fixture('3', '定时装置', project);
  expect(proposed(await classify([...unlisted, first]))).toBeUndefined();
  const result = await classify([...unlisted, first, fixture('4', '测量仪表', project)]);
  expect(result.filter((t) => t.kind === 'project')).toMatchObject([
    { name: project, meetings: ['1', '2', '3', '4'] },
  ]);
});

it('will not create a second project when another witness already has a manual project', async () => {
  const rows = [...unlisted, examples[2]];
  expect(
    proposed(await classify(rows, { ...policy, manualProjects: new Map([['3', 'locked']]) })),
  ).toBeUndefined();
});
it('will not silently reuse an old dossier after every supplier changes', async () => {
  const old = proposed(await classify(unlisted.map((p) => withParties(p))))!;
  expect(old).toBeDefined();
  const current = unlisted.map((p) => withParties(p, '乙方工坊'));
  expect(proposed(await classify(current))).toBeDefined();
  expect(
    proposed(await classify(current, policy, [{ ...old, id: 'old', status: 'active' }])),
  ).toBeUndefined();
});
it('distinguishes arrival-time discovery from backfill on 100 unnamed meetings across five objectives', async () => {
  const data = Array.from({ length: 100 }, (_, n) => {
    const id = String(n + 101);
    return revised(fixture(id, '测量仪器' + id), goal, '复原南馆第' + ((n % 5) + 1) + '区潮汐过程');
  });
  const input = data.map((m) => ({
    id: m.id,
    title: '例会',
    ingestedAt: m.id,
    date: null,
    text: m.content,
    names: [],
  }));
  const idx: DeliveryIndex = new Map();
  for (const m of data) for (const [id, d] of (await freeze(m)).proofIndex) idx.set(id, d);
  const proposals = { first: [] as Proposal[], back: [] as Proposal[] };
  const coverage = { first: new Set<string>(), back: new Set<string>() };
  arrivalCatalog(
    workspace,
    input.reverse(),
    [],
    [],
    new Map(),
    new Set(),
    [],
    () => false,
    coverage,
    proposals,
    {
      deliveryPolicy: policy,
      firstDelivery: idx,
      backDelivery: idx,
      finished: new Map(input.map((m) => [m.id, m.id + 'a'])),
      namesAt: new Map(),
      agendas: [],
    },
  );
  for (const pass of ['first', 'back'] as const) {
    const projects = proposals[pass].filter(
      (r): r is Extract<Proposal, { name: string }> => 'kind' in r && r.kind === 'project',
    );
    expect(projects.length).toBe(pass === 'first' ? 95 : 100);
    const assignments = new Map(projects.map((p) => [p.meeting, p.name]));
    for (const m of data.slice(pass === 'first' ? 5 : 0))
      expect(assignments.get(m.id)).toBe(m.mandate.context.objective.value);
  }
  expect(coverage.first.size).toBe(99);
  expect(coverage.back.size).toBe(100);
});

const formal = { id: 'official', name: project, status: 'active', kind: 'project' as const };
const namedRepeat = fixture('3', '水位图板', project);
const bridge = [...unlisted, namedRepeat];
it('recognizes a registered project when an independently repeated product names the commission', async () => {
  const opened = proposed(await classify(unlisted))!;
  const pending = { ...opened, id: 'pending', status: 'active' };
  const catalog = [formal, pending];
  const expected = [{ name: project, id: formal.id, meetings: ['1', '2', '3'] }];
  for (const input of [bridge, [...bridge].reverse()]) {
    expect((await classify(input, policy, catalog)).filter((t) => t.kind === 'project')).toMatchObject(
      expected,
    );
    expect((await classify(input, policy, [formal])).filter((t) => t.kind === 'project')).toMatchObject(
      expected,
    );
  }
  expect(proposed(await classify(bridge, { ...policy, cutoff: '2a' }, catalog))?.id).toBe('pending');
  expect(proposed(await classify(unlisted, policy, catalog))?.id).toBe('pending');
  expect(proposed(await classify(bridge))).toBeUndefined();
});
it('requires a registered leaf, two distinct unnamed deliveries and a repeat on the same terms', async () => {
  for (const input of [
    [unlisted[0], namedRepeat],
    [...unlisted, fixture('3', '另外一件', project)],
    [unlisted[0], fixture('2', '水位图板'), namedRepeat],
    [...unlisted, revised(namedRepeat, '三秒', '四秒')],
    [...unlisted, revised(namedRepeat, issuer, '新委托方')],
    [...unlisted, withParties(namedRepeat)],
    [...bridge, fixture('4', '水位图板', '竞争工程')],
    [...bridge, fixture('4', '阶梯灯箱', '竞争工程')],
    [...bridge, revised(fixture('4', '阶梯灯箱'), goal, '模拟太阳东升西落')],
  ]) {
    const tags = await classify(input, policy, [formal]);
    expect(tags.filter((t) => t.id === formal.id).flatMap((t) => t.meetings)).not.toContain('1');
  }
  for (const catalog of [
    [{ ...formal, deliveryOrigin: true }],
    [formal, { ...formal, id: 'child', parentId: formal.id, name: '分支' }],
    [{ ...formal, status: 'archived' }],
  ]) {
    expect(selected(await classify(bridge, policy, catalog)) ?? []).not.toContain('1');
  }
});
it('recomputes from the three independent sources after exclusions, locks and same-meeting edits', async () => {
  for (const i of ['1', '2', '3']) {
    for (const patch of [
      { deny: new Set([i + ':official']) },
      { manualProjects: new Map([[i, 'other']]) },
      { families: new Map([[i, i === '3' ? '1' : '3']]) },
    ]) {
      const r = await classify(bridge, { ...policy, ...patch }, [formal]);
      expect(selected(r) ?? []).not.toContain('1');
    }
  }
});

it('retains the second product when a fourth meeting names the same registered product again', async () => {
  const next = [...bridge, fixture('4', '水位图板', project)];
  expect(selected(await classify(next, policy, [formal]))).toEqual(['1', '2', '3', '4']);
  expect(selected(await classify([...next].reverse(), policy, [formal]))).toEqual(['1', '2', '3', '4']);
});
it('keeps a transferred assignment out after rejection of the unnamed project or the formal name', async () => {
  const pending = { ...proposed(await classify(unlisted))!, id: 'pending', status: 'active' };
  for (const patch of [
    { deny: new Set(['1:pending']) },
    { reservations: [{ name: project, owner: null }] },
    { reservations: [{ name: goal, owner: null }] },
  ]) {
    expect(selected(await classify(bridge, { ...policy, ...patch }, [formal, pending])) ?? []).not.toContain(
      '1',
    );
  }
});

it('keeps first assignment separate from backfill when the directory or the named source arrives late', async () => {
  const replay = async (data: typeof examples, createdAt: string, late?: string) => {
    const docs = data.map((d) => ({
      id: d.id,
      ingestedAt: d.id,
      date: null,
      title: '例会',
      text: d.content,
      names: [],
    }));
    const idx: DeliveryIndex = new Map();
    for (const e of data)
      for (const [id, row] of (await freeze(e)).proofIndex) {
        if (id === late) for (const p of row.proofs ?? []) p.at = '8a';
        idx.set(id, row);
      }
    const out: Record<'first' | 'back', Proposal[]> = { first: [], back: [] };
    arrivalCatalog(
      workspace,
      docs.reverse(),
      [{ ...formal, createdAt }],
      [],
      new Map(),
      new Set(),
      [],
      () => false,
      { first: new Set(), back: new Set() },
      out,
      {
        deliveryPolicy: policy,
        firstDelivery: idx,
        backDelivery: idx,
        finished: new Map(docs.map((d) => [d.id, d.id === late ? '8a' : d.id + 'a'])),
        namesAt: new Map(),
        agendas: [],
      },
    );
    return [out.first, out.back].map((rs) =>
      rs
        .filter((r) => 'scope' in r && r.scope === formal.id)
        .map((r) => r.meeting)
        .sort(),
    );
  };
  expect(await replay(bridge, '0')).toEqual([['3'], ['1', '2', '3']]);
  expect(await replay(bridge, '4')).toEqual([[], ['1', '2', '3']]);
  const earlier = [fixture('1', '水位图板', project), fixture('2', '水位图板'), fixture('3', '阶梯灯箱')];
  expect(await replay(earlier, '0')).toEqual([
    ['1', '3'],
    ['1', '2', '3'],
  ]);
  expect(await replay(earlier, '0', '1')).toEqual([['1'], ['1', '2', '3']]);
});

function order(f: (typeof examples)[number]) {
  return {
    turn: 3,
    quote: f.mandate.context.commissioner.quote,
    deliverable: f.mandate.deliverable,
    commissioner: issuer,
    commissionCue: '委托',
  };
}
it('retains a named commissioner without inventing acceptance, a recipient or a project', async () => {
  const idx: DeliveryIndex = new Map();
  for (const f of examples.slice(0, 2)) {
    const { proofIndex, restore, saved, prompt } = await freeze(f, order(f));
    expect(prompt).toContain('commissionCue');
    expect(saved.version).toBe(3);
    expect(JSON.stringify(saved)).not.toContain(issuer);
    expect(restore()[0]).toMatchObject(order(f));
    const copy = structuredClone(saved);
    copy.items[0].commissioner![1]--;
    expect(restore(copy)).toEqual([]);
    expect(restore({ ...saved, version: 1 })).toEqual([]);
    expect(proofIndex.get(f.id)).toMatchObject({
      clients: [issuer],
      projects: [],
      proofs: [{ commissioner: issuer, explicitOnly: true }],
    });
    for (const [id, d] of proofIndex) idx.set(id, d);
  }
  const docs = examples
    .slice(0, 2)
    .map((f) => ({ id: f.id, title: '例会', ingestedAt: f.id, text: f.content, date: null, names: [] }));
  const tags = (p = policy) => planTags(docs, [], [], [], new Map(), undefined, idx, p);
  expect(tags()).toEqual([expect.objectContaining({ kind: 'client', name: issuer, meetings: ['1', '2'] })]);
  expect(tags({ ...policy, families: new Map([['2', '1']]) })).toEqual([]);
  expect(tags({ ...policy, reservations: [{ name: issuer, owner: null, person: true }] })).toEqual([]);
  const client = { id: 'client', kind: 'client' as const, name: issuer, status: 'active' };
  const resolve = (deny = new Set<string>()) =>
    planTags(docs.slice(0, 1), [], [client], [], new Map(), undefined, idx, { ...policy, deny });
  expect(resolve()).toEqual([
    expect.objectContaining({ kind: 'client', name: issuer, id: 'client', meetings: ['1'] }),
  ]);
  expect(resolve(new Set(['1:client']))).toEqual([]);
});
it('rejects partial role swaps, ungrounded cues, hidden orders and cherry-picked clauses', async () => {
  const f = examples[0],
    m = order(f);
  for (const patch of [
    { commissionCue: undefined },
    { commissionCue: '要求' },
    { commissioner: '水位图板' },
    { provider: issuer },
    { project: issuer },
    { commissionCue: issuer },
    { context: f.mandate.context },
  ]) {
    expect((await freeze(f, { ...m, ...patch })).saved.items).toEqual([]);
  }
  for (const cue of ['受托', '接受委托', '收到', '签收']) {
    const quote = m.quote.replace('委托', cue);
    const changed = { ...f, content: f.content.replace(m.quote, quote) };
    expect((await freeze(changed, { ...m, quote, commissionCue: cue })).proofIndex.size).toBe(0);
  }
  for (const line of [
    '如果' + m.quote + '，再讨论',
    m.quote + '，后来撤回',
    '仅举例' + m.quote,
    '<!--\n\n' + m.quote + '\n\n-->',
  ]) {
    const g = { ...f, content: f.content.replace(m.quote, line) };
    const value = line.startsWith('<!--') ? { ...m, turn: 4 } : m;
    expect((await freeze(g, value, 7)).proofIndex.size).toBe(0);
  }
});
it('keeps parallel orders with similar actions apart and suppresses conflicting readings of one action', async () => {
  const quotes = ['青鸟社委托制作东馆水位图板', '鹭岛社委托制作西馆水位图板'];
  const content = quotes.join('，') + '。';
  const stage0 = buildStage0({ content });
  const commitments = quotes.map((quote, i) => ({
    localId: 'C' + (i + 1),
    text: '本周五前制作并交付' + quote.slice(-6),
    quote,
    anchorTurns: [1],
    mandate: {
      turn: 1,
      quote,
      commissioner: quote.slice(0, 3),
      commissionCue: '委托',
      deliverable: quote.slice(-6),
    },
  }));
  const run = async (items: typeof commitments) => {
    const completeWithSystem = vi.fn().mockResolvedValue(JSON.stringify({ commitments: items }));
    return runStage1({ llm: { completeWithSystem, complete: vi.fn() } } as any, { title: '', stage0 });
  };
  const r = await run(commitments);
  expect(r.skeleton.commitments.map((c) => c.quote)).toEqual(quotes);
  expect(r.mandates).toHaveLength(2);
  const same = await run([
    commitments[0],
    { ...commitments[0], localId: 'C2', mandate: { ...commitments[0].mandate, commissioner: '青鸟' } },
  ]);
  expect(same.skeleton.commitments).toHaveLength(1);
  expect(same.mandates).toEqual([]);
  const shared = quotes.map((q) => q.replace(/东馆|西馆/gu, '南馆'));
  const stage = buildStage0({ content: shared.join('，') + '。' });
  const orders = commitments.map((c, i) => ({
    ...c,
    text: '制作南馆水位图板',
    quote: shared[i],
    mandate: { ...c.mandate, quote: shared[i], deliverable: '南馆水位图板' },
  }));
  const evaluate = (swap: boolean) =>
    runStage1(
      {
        llm: {
          completeWithSystem: vi
            .fn()
            .mockResolvedValue(
              JSON.stringify({
                commitments: orders.map((c, i) => ({ ...c, mandate: orders[swap ? 1 - i : i].mandate })),
              }),
            ),
          complete: vi.fn(),
        },
      } as any,
      { title: '', stage0: stage },
    );
  expect((await evaluate(false)).mandates).toHaveLength(2);
  expect((await evaluate(true)).mandates).toEqual([]);
});
