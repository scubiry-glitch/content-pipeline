import { it, expect, vi } from 'vitest';
import { projectAffinity } from '../../../src/modules/meeting-notes/scope/projectAffinity.js';
const catalog = ['泵站维修', '水费结算'].map((name, i) => ({
  workspace: 'w',
  id: String(i),
  kind: 'project' as const,
  status: 'active',
  createdAt: '1',
  name,
}));
const vector = (x: number) => [x, Math.sqrt(1 - x * x)];
const encode = async (xs: string[]) =>
  xs.map((t) =>
    t === '泵站维修'
      ? [[1, 0]]
      : t === '水费结算'
        ? [[0, 1]]
        : t.includes('阀门')
          ? [vector(0.99)]
          : [vector(0.65)],
  );
const make = (id: string, when = '2') => {
  const quote = '阀门漏水需要更换橡胶垫和接头' + id;
  const more = '阀门压力测试安排到周三完成' + id;
  const text = [quote, more].join('\n\n');
  return {
    id,
    when,
    workspace: 'w',
    family: id,
    text,
    title: '日常工作',
    goals: ['阀门压力恢复正常'],
    links: new Set<string>(),
    nodes: [quote, more].map((s, i) => ({
      key: id + i,
      kind: 'mn.commitment',
      originalAction: true,
      text: s,
      sourceText: s,
      quote: s,
    })),
  };
};
const q = make('q', '4');
const anchors = q.nodes.map((n, i) => ({ workspace: 'w', meeting: 'q', key: n.key, turns: [i + 1] }));
const bg = Array.from({ length: 12 }, (_, i) => ({
  ...make('m' + i),
  text: '核实银行账目' + i,
  goals: ['核算水费'],
  nodes: [],
}));
const run = (docs = [...bg, q], scopes = catalog, j = encode, deny = new Set<string>()) =>
  projectAffinity('w', docs, scopes, anchors, deny, j);
it('recovers unspoken work from calibrated independent passages and anchored actions', async () => {
  const r = await run();
  expect(r.first.find((x) => x.meeting === 'q')).toMatchObject({
    ranked: '0',
    accepted: '0',
    actions: 2,
    passages: 2,
    stable: true,
  });
  expect(JSON.stringify(r)).not.toMatch(/阀门|泵站/);
});
it('does not learn from copies, equal times, other workspaces or future evidence', async () => {
  const docs = [
    q,
    ...bg.map((d) => ({ ...d, when: '4' })),
    ...bg.map((d) => ({ ...d, id: 'v' + d.id, text: '副本' + d.id, family: 'q' })),
    ...bg.map((d) => ({ ...d, id: 'x' + d.id, workspace: 'x' })),
  ];
  const r = await run(docs);
  expect(r.first.find((x) => x.meeting === 'q')?.accepted).toBeUndefined();
  expect(r.back.find((x) => x.meeting === 'q')?.accepted).toBe('0');
});
it('never promotes a runner-up after denial or a missing project', async () => {
  expect(
    (await run(undefined, undefined, encode, new Set(['q:0']))).first.find((x) => x.meeting === 'q')
      ?.accepted,
  ).toBeUndefined();
  for (const patch of [{ createdAt: '4' }, { workspace: 'x' }, { status: 'blocked' }]) {
    const r = await run(undefined, [{ ...catalog[0], ...patch }, catalog[1]]);
    expect(r.first.find((x) => x.meeting === 'q')?.accepted).toBeUndefined();
  }
});
it('requires distinct original turns and distributed work, even for a strong title', async () => {
  for (const d of [
    { ...q, nodes: q.nodes.map((n) => ({ ...n, originalAction: false })) },
    { ...q, nodes: [q.nodes[0], q.nodes[0]] },
    { ...q, goals: ['核算水费'] },
  ]) {
    const r = await run([...bg, d]);
    expect(r.first.find((x) => x.meeting === 'q')?.accepted).toBeUndefined();
  }
});
it('keeps raw texts and ungrounded notes out of other workspaces and checks encoder output', async () => {
  const bad = vi.fn(async (_xs: string[]): Promise<number[][][]> => []);
  await expect(
    run([...bg, q, { ...q, id: 'x', workspace: 'x', text: '外区机密' }], catalog, bad),
  ).rejects.toThrow(/count/);
  expect(JSON.stringify(bad.mock.calls)).not.toMatch(/外区机密/);
});

it('separates recoverable wrong mentions, late projects, and correct mentions after freeze', async () => {
  const { affinityReport } = await import('../../../scripts/knowledge/meeting-affinity.js');
  const snapshot = await run();
  const ref = { kind: 'project', meetingId: q.id, scopeId: '0', boundAt: '5' };
  const review = { workspace: 'w', meeting: q.id, scope: '0', at: '5', accepted: true };
  const check = (truth = [ref], createdAt = '1') =>
    affinityReport(
      'w',
      [{ ...q, text: '水费结算。' + q.text }],
      [{ ...catalog[0], createdAt }, catalog[1]],
      [],
      new Set(),
      { first: new Set<string>(), back: new Set<string>() },
      { first: snapshot.first.filter((x) => x.meeting === q.id), back: [] },
      truth,
      [review],
      [],
    ).first;
  expect(check().existingConflict).toMatchObject({ total: 1, reviewed: 1, accepted: { hit: 1 } });
  expect(check([ref], '4').late).toBe(1);
  expect(check([{ ...ref, scopeId: '1' }]).correctMention.accepted.conflict).toBe(1);
  expect(check([]).all.accepted.unknown).toBe(1);
  expect(JSON.stringify(check())).not.toMatch(/水费|阀门/);
});

it('refuses empty encodings, ties, and missing action evidence', async () => {
  const equal = async (texts: string[]) => texts.map(() => [[1, 0]]);
  const empty = async (texts: string[]) =>
    (await encode(texts)).map((v, i) => (texts[i] === q.goals[0] ? [] : v));
  expect(
    (await run(undefined, undefined, equal)).first.find((r) => r.meeting === 'q')?.accepted,
  ).toBeUndefined();
  await expect(run(undefined, undefined, empty)).rejects.toThrow(/vector/);
  const stale = await projectAffinity(
    'w',
    [...bg, q],
    catalog,
    anchors.map((a) => ({ ...a, workspace: 'elsewhere' })),
    new Set(),
    encode,
  );
  expect(stale.first.find((r) => r.meeting === 'q')).toMatchObject({ actions: 0 });
});
it('ignores undated descriptions at arrival and rejects a split meeting', async () => {
  const misleading = catalog.map((s, i) => ({ ...s, description: i ? '阀门' : '银行' }));
  const r = await projectAffinity('w', [...bg, q], misleading, anchors, new Set(), encode);
  expect(r.first.find((x) => x.meeting === 'q')?.accepted).toBe('0');
  expect(r.back.find((x) => x.meeting === 'q')?.accepted).not.toBe('0');
  const divided = { ...q, text: [q.text, '核对账单欠费', '账单核算'].join('\n\n') };
  expect((await run([...bg, divided])).first.find((x) => x.meeting === 'q')?.accepted).toBeUndefined();
});

it('requires an independent grounded project example and never learns through its copies', async () => {
  const ref = make('ref', '3');
  const example = { ...ref, title: '泵站维修', text: '泵站维修。' + ref.text };
  const anchors2 = ref.nodes.map((n, i) => ({ workspace: 'w', meeting: 'ref', key: n.key, turns: [i + 1] }));
  const check = async (family: string, when = '3', blocked = false) => {
    const r = await projectAffinity(
      'w',
      [...bg, { ...example, family, when }, q],
      catalog,
      [...anchors, ...anchors2],
      blocked ? new Set(['ref:0']) : new Set(),
      encode,
    );
    return r.first.find((x) => x.meeting === 'q');
  };
  expect((await check('ref'))?.witnessed).toBe('0');
  expect((await check('q'))?.witnessed).toBeUndefined();
  expect((await check('ref', '4'))?.witnessed).toBeUndefined();
  expect((await check('ref', '3', true))?.witnessed).toBeUndefined();
});

it('avoids treating a passing abbreviation or a protected subject as the project of a witness', async () => {
  const ref = make('ref', '3');
  const pts = ref.nodes.map((n, i) => ({ workspace: 'w', meeting: 'ref', key: n.key, turns: [i + 1] }));
  const check = async (source: string, blocked: string[], title = '泵站维修') => {
    const p = { ...ref, text: source, title };
    const r = await projectAffinity(
      'w',
      [...bg, p, q],
      catalog,
      [...anchors, ...pts],
      new Set(),
      encode,
      blocked,
    );
    return r.first.find((x) => x.meeting === 'q')?.nearest;
  };
  expect(await check('泵站维修。' + ref.text, [])).toBe('0');
  expect(await check('泵站维修。' + ref.text, ['泵站维修', '泵站', '维修'])).toBeUndefined();
  expect(await check('泵站。' + ref.text, [], '泵站')).toBeUndefined();
  expect(await check('泵站维修。水费结算。' + ref.text, [], '泵站维修和水费结算')).toBeUndefined();
});

it('distinguishes matching work from a target with its own role-free identity evidence', async () => {
  const ref = make('ref', '3');
  const p = { ...ref, title: '泵站维修', text: '泵站维修。' + ref.text };
  const pts = ref.nodes.map((n, i) => ({ workspace: 'w', meeting: 'ref', key: n.key, turns: [i + 1] }));
  const choose = async (target: typeof q) => {
    const r = await projectAffinity(
      'w',
      [...bg, p, target],
      catalog,
      [...anchors, ...pts],
      new Set(),
      encode,
    );
    return r.first.find((x) => x.meeting === 'q');
  };
  expect((await choose(q))?.anchored).toBeUndefined();
  const named = { ...q, title: '泵站维修', text: '泵站维修。' + q.text };
  expect((await choose(named))?.anchored).toBe('0');
  expect(
    (await choose({ ...named, title: '泵站维修和水费结算', text: '水费结算。' + named.text }))?.anchored,
  ).toBeUndefined();
});
