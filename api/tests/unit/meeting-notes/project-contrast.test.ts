import { expect, it } from 'vitest';
import { businessReport } from '../../../scripts/knowledge/meeting-report.js';
import { buildProjectCards } from '../../../src/modules/meeting-notes/scope/projectCards.js';
import { indexDefinitions } from '../../../src/modules/meeting-notes/scope/projectDefinitions.js';
import { projectContrast } from '../../../src/modules/meeting-notes/scope/projectContrast.js';

const catalog = ['青岚改造', '北川扩建'].map((name, i) => ({
  name,
  kind: 'project' as const,
  status: 'active',
  id: String(i),
  createdAt: '0',
}));
function doc(id: string, p = 0, named = true, family = id) {
  const name = named ? catalog[p].name : '';
  const goal = name + (p ? '改善照明电路' : '保障水泵供水');
  const job = name + (p ? '提交高压电缆绝缘清单' : '提交泵站阀门压力报告');
  const act = name + (p ? '核验照明灯具规格' : '检验过滤装置密封性能');
  return {
    id,
    when: id,
    workspace: 'w',
    family,
    title: name + '周会',
    goals: [goal],
    text: [goal, job, act, id].join('。'),
    nodes: [job, act].map((sourceText, i) => ({
      sourceText,
      text: sourceText,
      key: id + i,
      kind: 'mn.commitment',
      actor: 'engineer',
    })),
    links: new Set<string>(),
  };
}
const history = [doc('1'), doc('2'), doc('3'), doc('4', 1), doc('5', 1), doc('6', 1)];
const q = doc('7', 0, false);
async function run(docs = [...history, q], deny = new Set<string>(), scopes = catalog) {
  const encode = async (xs: string[]) => xs.map(() => [[1]]);
  const cards = await buildProjectCards('w', docs, scopes, deny, [], encode);
  const index = await indexDefinitions('w', cards, docs, scopes, encode, true);
  return projectContrast('w', index, scopes, deny);
}
it('finds the project from work that distinguishes it from other equally frequent work, without a query label', async () => {
  const r = (await run()).predict('7', true);
  expect(r.accepted).toBe('0');
  expect(new Set(r.sources)).toEqual(new Set(['1', '2', '3']));
  expect(r.actions.length).toBeGreaterThanOrEqual(2);
});
it('requires independent earlier meetings, not versions, tied or future rows', async () => {
  const docs = [
    ...history.slice(3),
    doc('1'),
    doc('2', 0, true, '1'),
    { ...doc('3'), when: '7' },
    doc('8'),
    q,
  ];
  const model = await run(docs);
  expect(model.predict('7', true).accepted).toBeUndefined();
  expect(model.predict('7', false).accepted).toBe('0');
});
it('vetoes withheld, competing or explicitly excluded projects', async () => {
  expect((await run(undefined, new Set(['7:0']))).predict('7', false).accepted).toBeUndefined();
  expect(
    (
      await run(
        undefined,
        undefined,
        catalog.map((s) => ({ ...s, createdAt: '7' })),
      )
    ).predict('7', true).accepted,
  ).toBeUndefined();
  expect(
    (await run([...history, { ...q, title: catalog[1].name }])).predict('7', true).accepted,
  ).toBeUndefined();
});
it('does not count common actions toward a distinction or trust a different workspace', async () => {
  const shared = history.map((d) => ({ ...d, nodes: q.nodes, text: d.text + '。' + q.text }));
  expect((await run([...shared, q])).predict('7', true).accepted).toBeUndefined();
  const cards = await buildProjectCards('w', [q], catalog, new Set(), [], async (xs) => xs.map(() => [[1]]));
  const index = await indexDefinitions('w', cards, [q], catalog, async (xs) => xs.map(() => [[1]]), true);
  expect(() => projectContrast('x', index, catalog, new Set())).toThrow(/workspace/);
});
it('separates late directory hits, ambiguous times, and independent new labels in a frozen replay', () => {
  const scopes = [
    { ...catalog[0], createdAt: '7' },
    { ...catalog[1], createdAt: '1' },
  ];
  const report = businessReport(
    [q, doc('8'), doc('9')],
    scopes,
    [{ meetingId: '7', kind: 'project', scopeId: '0', boundAt: '9' }],
    [],
    new Map(),
    new Map(),
    (id) => (id === '9' ? [{ id: undefined, name: '新机构', kind: 'client', meetings: ['8', '9'] }] : []),
  );
  const v = report(['7', '8', '9'], true, [
    { meeting: '7', scope: '0' },
    { meeting: '8', scope: '1' },
  ]);
  expect(v.covered).toBe(3);
  expect(v.atArrival).toMatchObject({
    covered: 2,
    lateOnly: 1,
    lateProject: 1,
    lateHit: 1,
    discoveredOnly: 1,
    project: { hit: 0, miss: 1, unverified: 1 },
  });
});
it('only uses references after predictions, separates unknowns and counts independent review disagreements once', async () => {
  const { contrastReplay } = await import('../../../scripts/knowledge/meeting-contrast.js');
  const docs = [...history, q];
  const encode = async (xs: string[]) => xs.map(() => [[1]]);
  const cards = await buildProjectCards('w', docs, catalog, new Set(), [], encode);
  const index = await indexDefinitions('w', cards, docs, catalog, encode, true);
  const { projectForest } = await import('../../../src/modules/meeting-notes/scope/projectForest.js');
  const { groups, predict } = projectForest('w', index, catalog, new Set(), []);
  const reports = (scope?: string) =>
    contrastReplay(
      'w',
      index,
      catalog,
      new Set(),
      new Map(scope ? [['7', new Set([scope])]] : []),
      [],
      groups,
      (_first, _ids, choices) => ({ covered: choices.length }),
    )(['7'], true, [predict('7', true)], []);
  expect(reports('0')).toMatchObject({ accepted: { hit: 1 }, covered: 1 });
  expect(reports('1')).toMatchObject({ accepted: { conflict: 1 }, covered: 1 });
  expect(reports()).toMatchObject({ accepted: { unknown: 1 }, covered: 1 });
  expect(JSON.stringify(reports('0'))).not.toMatch(/青岚|阀门|engineer/);
});
it('recomputes the directory before prediction and never treats a later exact name as a contemporaneous project', async () => {
  const { arrivalCatalog } = await import('../../../scripts/knowledge/meeting-arrival.js');
  const input = [doc('1'), doc('2'), doc('3')].map((d) => ({
    ...d,
    date: null,
    ingestedAt: d.when,
    names: [],
    title: '青岚改造项目周会',
    text: '项目名称：青岚改造项目。' + d.id,
  }));
  const later = [{ ...catalog[0], name: '青岚改造项目', createdAt: '3' }];
  const refs = input.map((m) => ({ meetingId: m.id, scopeId: '0', kind: 'project' }));
  const audit = arrivalCatalog('w', input, later, [], new Map(), new Set(), refs, () => false);
  expect(audit).toMatchObject({
    total: 3,
    emptyDirectory: 3,
    covered: 2,
    project: { hit: 0 },
    created: { project: 2, matched: 2 },
  });
  const copies = input.map((m) => ({ ...m, family: 'same' }));
  expect(arrivalCatalog('w', copies, later, [], new Map(), new Set(), refs, () => false).covered).toBe(0);
});
it('counts each linked meeting pair once and checks whether both accepted references are still current', async () => {
  const { pairAudit } = await import('../../../scripts/knowledge/meeting-contrast.js');
  const point = (meeting: string) => ({ meeting, slot: 0, family: meeting, key: meeting, statement: 0 });
  const a = point('a'),
    b = point('b');
  const edge = { a, b, score: 1, object: true, goal: false, owner: false };
  const groups = [{ nodes: [a, b], edges: [edge, { ...edge, a: b, b: a, owner: true }] }];
  const labels = new Map([
    ['a', new Set(['0'])],
    ['b', new Set(['1'])],
  ]);
  const reviews = [
    { meeting: 'a', scope: '0', accepted: true },
    { meeting: 'b', scope: '1', accepted: true },
  ];
  expect(pairAudit(groups, labels, reviews, ['b'])).toMatchObject({
    all: { total: 1, same: 0 },
    owner: { total: 1 },
    bothReviewed: { total: 1, same: 0 },
  });
  reviews[1].scope = '0';
  expect(pairAudit(groups, labels, reviews, ['a']).bothReviewed.total).toBe(0);
  expect(pairAudit(groups, labels, reviews, ['x']).all.total).toBe(0);
});
it('does not rediscover a rejected project under an alias even if the rejection was for a later ID', async () => {
  const { arrivalCatalog } = await import('../../../scripts/knowledge/meeting-arrival.js');
  const input = [doc('1'), doc('2')].map((d) => ({
    ...d,
    date: null,
    ingestedAt: d.when,
    names: [],
    title: '青岚改造项目周会',
    text: '项目名称：青岚改造项目。' + d.id,
  }));
  const later = [{ ...catalog[0], aliases: ['青岚改造项目'], createdAt: '3' }];
  const report = arrivalCatalog('w', input, later, [], new Map(), new Set(['2:0']), [], () => false);
  expect(report.covered).toBe(0);
});
it('rechecks every supporting family and rejects an apparent distinction that depends on one example', async () => {
  const { contrastStability } = await import('../../../scripts/knowledge/meeting-contrast.js');
  const runCheck = async (docs: typeof history) => {
    const encode = async (xs: string[]) => xs.map(() => []);
    const cards = await buildProjectCards('w', docs, catalog, new Set(), [], encode);
    const index = await indexDefinitions('w', cards, docs, catalog, encode, true);
    return contrastStability(
      'w',
      index,
      catalog,
      new Set(),
      [{ kind: 'project', meetingId: '7', scopeId: '0' }],
      ['7'],
    );
  };
  expect((await runCheck([...history, q])).first.stable.hit).toBe(1);
  const fragile = (await runCheck([...history.slice(1), q])).first;
  expect(fragile.accepted.hit).toBe(1);
  expect(fragile.stable.hit).toBe(0);
});
