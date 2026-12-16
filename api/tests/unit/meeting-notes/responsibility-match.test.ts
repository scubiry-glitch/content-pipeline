import { it, expect, vi } from 'vitest';
import { matchResponsibilities } from '../../../src/modules/meeting-notes/scope/responsibilityMatch.js';
const catalog = ['青峰工程', '东山改造'].map((name, i) => ({
  id: String(i),
  kind: 'project' as const,
  status: 'active',
  name,
  createdAt: '1',
  workspace: 'w',
}));
function event(
  id: string,
  when: string,
  name: string,
  words = ['供水阀门', '桥墩地基'],
  people = ['a', 'b'],
) {
  const nodes = words.map((word, i) => {
    const quote = name + word + '测试交付安排在周三' + id + i;
    return {
      key: id + i,
      kind: 'mn.commitment',
      actor: people[i],
      quote,
      text: quote,
      sourceText: word + '测试交付' + id + i,
      originalAction: true,
    };
  });
  const text = nodes.map((n) => n.quote).join('\n\n');
  const anchors = nodes.map((n, i) => ({ workspace: 'w', meeting: id, key: n.key, turns: [i + 1] }));
  return {
    doc: {
      workspace: 'w',
      id,
      when,
      family: id,
      nodes,
      text,
      title: name,
      goals: [],
      links: new Set<string>(),
    },
    anchors,
  };
}
const a = event('m1', '2', '青峰工程'),
  b = event('m2', '3', '东山改造', ['屋顶防水', '二楼装修']),
  q = event('m3', '4', '');
const encode = async (xs: string[]) =>
  xs.map((x) => [['阀门', '桥墩', '防水', '装修'].map((w) => Number(x.includes(w)))]);
type Events = ReturnType<typeof event>[];
async function replay(xs: Events, scopes = catalog, deny = new Set<string>(), encoder = encode) {
  const r = await matchResponsibilities(
    'w',
    xs.map((x) => x.doc),
    scopes,
    xs.flatMap((x) => x.anchors),
    deny,
    encoder,
    [],
  );
  return { first: r.first.find((x) => x.meeting === 'm3'), back: r.back.find((x) => x.meeting === 'm3') };
}
it('distinguishes the same team working on different projects by comparing both action and quote', async () => {
  const result = await replay([q, b, a]);
  expect(result.first).toMatchObject({ aligned: '0', supported: '0', team: '0', multiple: true });
  expect(JSON.stringify(result)).not.toMatch(/供水|青峰|周三/);
});
it('does not mistake a team with swapped assignments for the same work', async () => {
  const switched = event('alt', '2', '东山改造', undefined, ['b', 'a']);
  expect((await replay([q, switched])).first?.aligned).toBeUndefined();
});
it('abstains on identical work for competing projects, even if one is denied', async () => {
  const rival = event('alt', '2', '东山改造');
  for (const deny of [new Set<string>(), new Set(['m3:1'])]) {
    expect((await replay([q, a, rival], catalog, deny)).first?.supported).toBeUndefined();
  }
});
it('respects family, workspace, creation and admission cutoffs for each phase', async () => {
  const later = event('late', '4', '青峰工程');
  const r = await replay([q, later]);
  expect(r.first?.aligned).toBeUndefined();
  expect(r.back?.supported).toBe('0');
  for (const change of [{ workspace: 'x' }, { family: 'm3' }, { text: q.doc.text }])
    expect((await replay([q, { ...a, doc: { ...a.doc, ...change } }])).first?.aligned).toBeUndefined();
  const lateCatalog = catalog.map((s) => ({ ...s, createdAt: '4' }));
  expect((await replay([q, a], lateCatalog)).first?.aligned).toBeUndefined();
  expect((await replay([q, a], lateCatalog)).back?.supported).toBe('0');
});
it('requires live commitments with different grounded turns and no suppressed prediction', async () => {
  for (const patch of [
    { originalAction: false },
    { kind: 'mn.decision' },
    { actor: '' },
    { quote: '转写已修改无法定位' },
  ]) {
    const d = { ...q, doc: { ...q.doc, nodes: q.doc.nodes.map((n) => ({ ...n, ...patch })) } };
    expect((await replay([a, d])).first?.aligned).toBeUndefined();
  }
  const once = { ...q, anchors: q.anchors.slice(0, 1) };
  expect((await replay([a, once])).first?.supported).toBeUndefined();
  for (const id of ['m1:0', 'm3:0'])
    expect((await replay([a, q], catalog, new Set([id]))).first?.supported).toBeUndefined();
});
it('requires both views to agree on each match', async () => {
  const changed = event('src', '2', '青峰工程', ['屋顶防水', '二楼装修']);
  changed.doc.nodes.forEach((n, i) => (n.sourceText = a.doc.nodes[i].sourceText));
  expect((await replay([q, changed])).first?.aligned).toBeUndefined();
  const bad = vi.fn(async (_: string[]): Promise<number[][][]> => []);
  await expect(replay([a, q], catalog, new Set(), bad)).rejects.toThrow(/vector/);
});

it('reports whether a shared owner can distinguish a project before seeing names and never prints the underlying evidence', async () => {
  const { responsibilityReport } = await import('../../../scripts/knowledge/meeting-responsibility.js');
  const xs = [q, a, b];
  const docs = xs.map((x) => x.doc);
  const frozen = await matchResponsibilities(
    'w',
    docs,
    catalog,
    xs.flatMap((x) => x.anchors),
    new Set(),
    encode,
    [],
  );
  const ref = (m: string, s: string) => ({ meetingId: m, scopeId: s, kind: 'project' });
  const report = (r: ReturnType<typeof ref>[]) =>
    responsibilityReport(
      'w',
      docs,
      catalog,
      new Set(),
      { first: new Set(['m1', 'm2']), back: new Set(['m1', 'm2', 'm3']) },
      frozen,
      r,
      ['m3'],
    );
  const result = report([ref('m1', '0'), ref('m2', '1'), ref('m3', '0')]);
  expect(result.first.noMention).toMatchObject({
    total: 1,
    closest: { hit: 1 },
    checked: { hit: 1 },
    competing: 1,
  });
  expect(result.back.all.total).toBe(0);
  expect(result.first.simulated).toBe(3);
  expect(report([]).first.all.checked.unknown).toBe(1);
  expect(report([ref('m3', '1')]).first.all.checked.conflict).toBe(1);
  expect(JSON.stringify(result)).not.toMatch(/青峰|阀门|m3/);
});

it('retrieves the closest team before resolving its name, and never uses the target or late feedback at arrival', async () => {
  const { resolveTeam } = await import('../../../src/modules/meeting-notes/scope/responsibilityMatch.js');
  const hidden = event('c', '2', '');
  const xs = [q, hidden, b];
  const r = await replay(xs);
  expect(r.first?.crew).toBe('c');
  expect(r.first?.crewName).toBeUndefined();
  const feedback = { workspace: 'w', meeting: 'c', scope: '0', accepted: true, at: '3' };
  const check = (
    reviews: (typeof feedback)[],
    first = true,
    holdout: string[] = [],
    deny = new Set<string>(),
    scopes = catalog,
  ) =>
    resolveTeam(
      'w',
      r.first!,
      xs.map((x) => x.doc),
      scopes,
      reviews,
      deny,
      first,
      holdout,
    );
  expect(check([feedback])).toBe('0');
  expect(check([{ ...feedback, at: '4' }])).toBeUndefined();
  expect(check([{ ...feedback, at: '4' }], false)).toBe('0');
  expect(check([feedback], true, ['c'])).toBeUndefined();
  expect(check([feedback], true, [], new Set(['m3:0']))).toBeUndefined();
  expect(
    check(
      [feedback],
      true,
      [],
      new Set(),
      catalog.map((s) => ({ ...s, createdAt: '5' })),
    ),
  ).toBeUndefined();
  for (const patch of [{ workspace: 'x' }, { meeting: 'm3' }, { accepted: false }])
    expect(check([{ ...feedback, ...patch }])).toBeUndefined();
  expect(check([feedback, { ...feedback, scope: '1' }])).toBeUndefined();
});
it('does not infer joint work from one shared actor or from two identical competing pairs', async () => {
  const lone = event('l', '2', '青峰工程', ['供水阀门', '桥墩地基'], ['a', 'third']);
  expect((await replay([lone, q])).first?.crew).toBeUndefined();
  expect((await replay([a, q, event('alt', '3', '东山改造')])).first?.crew).toBeUndefined();
});

it('scores a right meeting with the wrong project name as an identity conflict, not a hit', async () => {
  const { responsibilityReport } = await import('../../../scripts/knowledge/meeting-responsibility.js');
  const xs = [q, a];
  const docs = xs.map((x) => x.doc);
  const frozen = await matchResponsibilities(
    'w',
    docs,
    catalog,
    xs.flatMap((x) => x.anchors),
    new Set(),
    encode,
    [],
  );
  const refs = docs.map((d) => ({ meetingId: d.id, scopeId: '1', kind: 'project' }));
  const later = [{ workspace: 'w', meeting: 'm1', scope: '1', accepted: true, at: '5' }];
  const audit = responsibilityReport(
    'w',
    docs,
    catalog,
    new Set(),
    { first: new Set(['m1']), back: new Set(['m1']) },
    frozen,
    refs,
    [],
    later,
  );
  expect(audit.first.noMention).toMatchObject({
    crew: { hit: 1 },
    crewName: { conflict: 1 },
    assisted: { selected: 0 },
  });
  expect(audit.back.noMention).toMatchObject({
    crew: { hit: 1 },
    crewName: { conflict: 1 },
    assisted: { hit: 1 },
  });
  expect(audit.back.all.checked.conflict).toBe(1);
});
it('won’t let one repeated meeting supply two independent project votes', async () => {
  const p = event('p', '2', '青峰工程');
  p.doc.family = 'm1';
  const result = await replay([q, a, p]);
  expect(result.first?.peers).toHaveLength(1);
  expect(result.first?.repeated).toBeUndefined();
  const r = await replay(
    [q, a],
    catalog.map((s) => ({ ...s, workspace: 'elsewhere' })),
  );
  expect(r.first?.crewName).toBeUndefined();
  expect(r.first?.checked).toBeUndefined();
});
