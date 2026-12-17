import { it, expect, vi } from 'vitest';
import { buildProjectCards } from '../../../src/modules/meeting-notes/scope/projectCards.js';
import {
  indexDefinitions,
  defineProjects,
} from '../../../src/modules/meeting-notes/scope/projectDefinitions.js';
const catalog = ['东山建设', '河湾工程'].map((name, i) => ({
  name,
  id: String(i),
  kind: 'project' as const,
  status: 'active',
}));
const doc = (id: string, k = 0, named = true) => {
  const name = named ? catalog[k].name : '';
  const goal = k ? '检查码头起重机械' : '改造机场排水系统';
  const delivery = k ? '审核吊装设备清单' : '提交泵站调试报告';
  return {
    id,
    when: id === 'q' ? '4' : '1',
    workspace: 'w',
    title: name,
    goals: [name + goal],
    text: name + '本期要' + goal + '。' + name + '明天' + delivery + '。场次' + id + '。',
    nodes: [
      {
        kind: 'mn.commitment',
        actor: 'person' + k,
        key: 'key' + id,
        text: '不进入编码的附注',
        sourceText: name + delivery,
      },
    ],
    links: new Set<string>(),
  };
};
const a = doc('a'),
  b = doc('b'),
  c = doc('c', 1),
  d = doc('d', 1),
  q = doc('q', 0, false);
const encode = vi.fn(async (xs: string[]) =>
  xs.map((x) => (x.includes('泵站') || x.includes('机场') ? [[1, 0]] : [[0, 1]])),
);
async function check(docs = [a, b, c, d, q], first = true, denied: string[] = []) {
  const cards = await buildProjectCards('w', docs, catalog, new Set(denied), [], encode);
  const index = await indexDefinitions('w', cards, docs, catalog, encode);
  return defineProjects(index, first).find((r) => r.meeting === 'q')!;
}
it('extracts a named project definition with independent provenance and compares an unlabelled goal, delivery and owner against a competitor', async () => {
  const result = await check();
  expect(result.accepted).toBe('0');
  const definition = result.definitions.find((t) => t.scope === '0')!;
  expect(definition.goal.text).toContain('机场');
  expect(definition.delivery.text).toContain('调试报告');
  expect(definition.delivery.actor).toBe('person0');
  expect(definition.delivery.sources.map((s) => s.meeting).sort()).toEqual(['a', 'b']);
  expect(definition.delivery.sources[0].key).toBeTruthy();
  expect(definition.delivery.counterexample.scope).toBe('1');
  expect(JSON.stringify(encode.mock.calls)).not.toMatch(/东山建设|河湾工程|person0|附注/);
});
it('prevents a confirmed meeting teaching its own other version or crossing a time or workspace boundary', async () => {
  for (const v of [
    { ...b, when: '4' },
    { ...b, workspace: 'x' },
    { ...b, text: a.text },
    { ...b, family: 'q' },
    { ...b, when: '' },
  ]) {
    expect((await check([a, v, c, d, q])).accepted).toBeUndefined();
  }
  expect((await check([a, { ...b, when: '5' }, c, d, q], false)).accepted).toBe('0');
  expect((await check(undefined, true, ['q:0'])).accepted).toBeUndefined();
  expect((await check(undefined, true, ['b:0'])).accepted).toBeUndefined();
});
it('will not transfer an unnamed project by similarity after ownership changes or the original material disappears', async () => {
  for (const v of [
    { ...q, nodes: [{ ...q.nodes[0], actor: 'other' }] },
    { ...q, text: '本期要改造机场排水系统。' },
    { ...q, nodes: [] },
    { ...q, goals: [] },
    { ...q, title: '河湾工程' },
    { ...q, text: q.text + '本次不属于东山建设。' },
  ]) {
    expect((await check([a, b, c, d, v])).accepted).toBeUndefined();
  }
});
it('abstains if the same deliverable and person occur in another project or no rival project can be checked', async () => {
  const rival = { ...c, text: c.text + '另需提交泵站调试报告。', nodes: [{ ...q.nodes[0], key: 'r' }] };
  expect((await check([a, b, rival, d, q])).accepted).toBeUndefined();
  expect((await check([a, b, q])).accepted).toBeUndefined();
});
it('only outputs aggregate counts and measures a genuinely new project apart from an already classified meeting', async () => {
  const { definitionReport } = await import('../../../scripts/knowledge/meeting-definitions.js');
  const out = await check();
  const refs = [{ meetingId: 'q', scopeId: '0', kind: 'project' }];
  const stats = definitionReport([out], refs, new Set(), ['q']);
  expect(stats).toMatchObject({
    eligible: 1,
    known: 1,
    available: 1,
    unnamed: 1,
    accepted: { hit: 1, unnamedHit: 1, conflict: 0 },
  });
  expect(JSON.stringify(stats)).not.toMatch(/泵站|机场|person|keya/);
  const blocked = definitionReport([out], refs, new Set(['q:0']), ['q']);
  expect(blocked.accepted.hit).toBe(0);
});
it('requires owner equality for every excluded workspace before using cross-workspace fingerprints', async () => {
  const { auditBusiness } = await import('../../../scripts/knowledge/meeting-business.js');
  const query = vi.fn(async (sql: string, values: string[]) => {
    if (sql.includes('transaction_read_only')) return { rows: [{ safe: true }] };
    if (sql.includes('owner_id')) return { rowCount: values[1] === 'first' ? 1 : 0 };
    throw Error('read too early');
  });
  await expect(auditBusiness({ query } as never, 'test', ['first', 'other'])).rejects.toThrow('owner');
  expect(query.mock.calls.map((x) => x[1])).toEqual([undefined, ['test', 'first'], ['test', 'other']]);
});
it('counts independent project history separately from evidence that can identify that project', async () => {
  const { projectSupport } = await import('../../../scripts/knowledge/meeting-definitions.js');
  const docs = [a, b, q, c, d];
  const cards = await buildProjectCards('w', docs, catalog, new Set(), [], encode);
  const refs = [a, b, q].map((t) => ({
    meetingId: t.id,
    scopeId: '0',
    kind: 'project',
    boundAt: '3',
    confirmed: true,
  }));
  const stats = projectSupport(cards, refs, new Set(), ['q'], true);
  expect(stats).toMatchObject({
    known: 1,
    unnamed: 1,
    repeat: 1,
    confirmed: 1,
    anchors: 1,
    unnamedRepeat: 1,
    unnamedAnchors: 1,
  });
  expect(projectSupport(cards, refs, new Set(['b:0']), ['q'], true)).toMatchObject({
    repeat: 0,
    anchors: 1,
    confirmed: 0,
  });
  expect(
    projectSupport(
      cards,
      refs.map((r) => ({ ...r, boundAt: '5' })),
      new Set(),
      ['q'],
      true,
    ),
  ).toMatchObject({ repeat: 1, confirmed: 0 });
  expect(
    projectSupport(
      {
        ...cards,
        rows: cards.rows.map((r) =>
          r.id === 'b' ? { ...r, family: cards.rows.find((x) => x.id === 'a')!.family } : r,
        ),
      },
      refs,
      new Set(),
      ['q'],
      true,
    ),
  ).toMatchObject({ repeat: 0, anchors: 0 });
});
it('never overrides an existing project or an exclusion when testing a learned definition', async () => {
  const { goalReport } = await import('../../../scripts/knowledge/meeting-goals.js');
  const { businessReport } = await import('../../../scripts/knowledge/meeting-report.js');
  const vote = await check();
  const refs = [{ meetingId: 'q', kind: 'project', scopeId: '0', boundAt: '5' }];
  const report = businessReport([q], catalog, refs, [], new Map(), new Map(), () => []);
  const score = (base: string[] = [], deny: string[] = []) =>
    goalReport(
      [q],
      catalog,
      new Set(deny),
      base.map((scope) => ({ meeting: 'q', scope })),
      [],
      new Map(),
      true,
      report,
      [],
      refs,
      [],
      [],
    );
  expect(score().withCards(['q'], []).covered).toBe(0);
  expect(score().withCards(['q'], [], [vote]).project.hit).toBe(1);
  expect(score(['1']).withCards(['q'], [], [vote]).project.conflict).toBe(1);
  expect(score([], ['q:0']).withCards(['q'], [], [vote]).covered).toBe(0);
  expect(score().withCards(['q'], [], [{ ...vote, evidence: [] }]).covered).toBe(0);
});
it('refuses to join a card index from a different workspace even if meeting IDs collide', async () => {
  const cards = await buildProjectCards('w', [a], catalog, new Set(), [], encode);
  const local = vi.fn(encode);
  await expect(indexDefinitions('x', cards, [{ ...a, workspace: 'x' }], catalog, local)).rejects.toThrow(
    'workspace',
  );
  expect(local).not.toHaveBeenCalled();
});
it('distinguishes absent project examples from indistinguishable deliveries without revealing sources', async () => {
  const { definitionInventory } = await import('../../../scripts/knowledge/meeting-definitions.js');
  const docs = [a, b, c, d, q];
  const cards = await buildProjectCards('w', docs, catalog, new Set(), [], encode);
  const stats = async (model: typeof encode) =>
    definitionInventory(await indexDefinitions('w', cards, docs, catalog, model), catalog);
  expect(await stats(encode)).toMatchObject({
    repeated: 2,
    groundedPairs: 2,
    distinct: 2,
    withoutDescription: 2,
  });
  const constant = vi.fn(async (xs: string[]) => xs.map(() => [[1, 0]]));
  expect(await stats(constant)).toMatchObject({ groundedPairs: 2, distinct: 0, withoutDescription: 0 });
});
