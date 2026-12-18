import { ledgerStudy } from '../../../scripts/knowledge/meeting-ledger.js';
import { it, expect } from 'vitest';
import {
  projectLedger,
  resolveLedger,
  growProjects,
} from '../../../src/modules/meeting-notes/scope/projectLedger.js';
import { ledgerFixture } from '../../../scripts/knowledge/meeting-ledger-fixture.js';
import type { WorkDoc } from '../../../src/modules/meeting-notes/scope/stageWork.js';

function doc(id: string, when: string, quote: string): WorkDoc {
  return {
    id,
    workspace: 'w',
    title: '例会',
    when,
    text: quote,
    goals: [],
    nodes: [
      {
        kind: 'mn.commitment',
        key: 'fact-' + id,
        quote,
        sourceText: '履约' + quote,
        originalAction: true,
        actor: 'private-id',
      },
    ],
  };
}
const a = doc('a', '1', '飞舟计划本周交付低温样机');
const b = doc('b', '3', '上批温控装置退修');
const c = doc('c', '5', '飞舟计划完成验收');
const catalog = [
  {
    name: '飞舟计划',
    kind: 'project' as const,
    id: 'private-scope',
    workspace: 'w',
    status: 'active',
    createdAt: '0',
  },
];
const input = { workspace: 'w', docs: [a, b, c], catalog, deny: new Set<string>() };
const seed = { workspace: 'w', meeting: 'a', key: 'fact-a', name: '飞舟计划', at: '2' };
it('only uses earlier independent and permitted evidence, omitting private keys', () => {
  const docs = [
    a,
    b,
    c,
    { ...doc('other', '0', '飞舟计划外部'), workspace: 'x' },
    { ...doc('copy', '1', '飞舟计划副本'), family: 'b' },
  ];
  const index = projectLedger({ ...input, docs, written: new Map([['fact-a', '3']]) });
  const first = index('b', true);
  expect(first.request.projects[0].history).toEqual([{ quote: a.text }]);
  expect(index('b', false).request.projects[0].history).toHaveLength(2);
  expect(JSON.stringify(first.request)).not.toMatch(/private|副本|外部|验收|履约飞舟/);
  expect(
    projectLedger({ ...input, deny: new Set(['a:private-scope']) })('b', true).request.projects[0].history,
  ).toEqual([]);
  expect(
    projectLedger({ ...input, deny: new Set(['b:private-scope']) })('b', true).request.projects,
  ).toHaveLength(0);
});
it('keeps the seed pending until another meeting selects that cited work, backfills without backdating', () => {
  const index = projectLedger({ ...input, catalog: [] }, [seed]);
  const start = { at: 'T1', start: seed.name };
  const choice = { at: 'T1', pick: 'P1' };
  for (const first of [true, false]) {
    const cases = [index('a', first), index('b', first)];
    expect(cases[1].request.projects[0].history[0].quote).toBe(a.text);
    const r = resolveLedger(cases, [start, choice]);
    expect(r.picks.map((x) => x.meeting)).toEqual(first ? ['b'] : ['a', 'b']);
    expect(r.picks.find((t) => t.meeting === 'b')?.evidence[0].prior).toEqual({
      meeting: 'a',
      fact: 'fact-a',
    });
    expect(resolveLedger(cases, [{}, choice]).picks).toHaveLength(0);
  }
});
it('rejects late, fabricated, revoked and out-of-sample seeds and ambiguous duplicate origins', () => {
  for (const s of [
    { ...seed, at: '3' },
    { ...seed, name: '虚构项目' },
    { ...seed, key: 'fact-c' },
    { ...seed, workspace: 'x' },
  ]) {
    expect(projectLedger({ ...input, catalog: [] }, [s])('b', true).request.projects).toHaveLength(0);
  }
  expect(
    projectLedger({ ...input, catalog: [{ ...catalog[0], status: 'blocked' }] }, [seed])('b', true).request
      .projects,
  ).toHaveLength(0);
  const index = projectLedger({ ...input, catalog: [] }, [seed, { ...seed, meeting: 'c', key: 'fact-c' }]);
  expect(index('b', false).request.projects).toHaveLength(0);
});
it('matches aligned item handles only and never promotes an invalid or accidental choice', () => {
  const p = projectLedger(input)('b', true);
  for (const row of [
    { pick: 'P2', at: 'T1' },
    { pick: 'P1', at: 'H1.1' },
    { pick: 'P1', at: 'T1', start: 'xx' },
    null,
  ]) {
    expect(resolveLedger([p], [row]).invalid).toBe(1);
  }
  expect(() => resolveLedger([p], [])).toThrow();
  expect(resolveLedger([p], [{ pick: 'P1', at: 'T1' }]).picks[0].origin).toBe('private-scope');
});
it('compares grounded history against names only on the exact same unseen meeting', async () => {
  const other = { ...catalog[0], id: 'alt', name: '大雁计划' };
  const refs = [{ kind: 'project', scopeId: 'private-scope', meetingId: 'b' }];
  const data = { ...input, docs: [a, b], refs, catalog: [...catalog, other], seeds: [] };
  const encode = async (xs: string[]) =>
    xs.map((x) => [
      [
        Number(x.includes('温') || x === '大雁计划') * (x === '大雁计划' ? 0.5 : 1),
        Number(!x.includes('温') && x !== '大雁计划'),
      ],
    ]);
  const report = await ledgerStudy(data, encode);
  expect(report.first.known).toMatchObject({
    reference: 1,
    available: 1,
    withHistory: 1,
    withStage: 1,
    implicit: 1,
  });
  expect(report.first.names.project.conflict).toBe(1);
  expect(report.first.history.project.hit).toBe(1);
  expect(report.first.changed).toMatchObject({ gained: 1, lost: 0 });
  expect(JSON.stringify(report)).not.toMatch(/private|飞舟|温控/);
  const hidden = await ledgerStudy({ ...data, refs: [] }, encode);
  expect(hidden.first.history.covered).toBe(report.first.history.covered);
  expect(hidden.first.history.project.unknown).toBe(2);
});
it('never assigns unavailable catalog items or counts a matching provisional name as a directory hit', async () => {
  const r = await ledgerStudy(
    {
      ...input,
      docs: [a, b],
      catalog: [{ ...catalog[0], createdAt: '5' }],
      refs: [{ kind: 'project', scopeId: 'private-scope', meetingId: 'b' }],
      seeds: [seed],
    },
    async (xs) => xs.map(() => [[1]]),
  );
  expect(r.first.history.covered).toBe(0);
  expect(r.first.drafts).toMatchObject({ offered: 1, matchedName: 1 });
  expect(r.back.history.project.hit).toBe(1);
  expect(r.back.drafts.offered).toBe(0);
});
it('learns a grounded first project, supplies it to later meetings and recovers its origin only on replay', async () => {
  const input = { workspace: 'w', docs: [b, a], catalog: [], deny: new Set<string>() };
  const result = await growProjects(input, async (q) => {
    if (q.current[0].quote === a.text) {
      expect(q.projects).toHaveLength(0);
      return { at: 'T1', start: '飞舟计划' };
    }
    expect(q.projects[0].name).toBe('飞舟计划');
    return { at: 'T1', pick: q.projects[0].code };
  });
  expect(result.first.picks.map((p) => p.meeting)).toEqual(['b']);
  expect(result.back.picks.map((p) => p.meeting).sort()).toEqual(['a', 'b']);
  expect(result.back.picks.find((p) => p.meeting === 'a')?.evidence[0].confirmedBy?.meeting).toBe('b');
});
it('never offers a model-invented name or backdates a proposal to an equal-time meeting', async () => {
  const result = await growProjects(
    { ...input, catalog: [], docs: [a, { ...b, when: a.when }, c] },
    async (q) => {
      expect(q.projects).toHaveLength(0);
      return q.current[0].quote === a.text ? { at: 'T1', start: '航天行动' } : {};
    },
  );
  expect(result.first.picks).toHaveLength(0);
  expect(result.back.picks).toHaveLength(0);
});
it('does not learn from hidden metadata or rewrite the case of a transcript citation', () => {
  const old = doc('x', '1', '<!--飞舟计划-->' + '普通讨论');
  const raw = { ...doc('y', '2', '飞舟计划给AB组交图纸'), nodes: [] };
  const proj = projectLedger({ ...input, docs: [old, raw, b] })('b', true).request.projects[0];
  expect(proj.history).toEqual([{ quote: '飞舟计划给AB组交图纸' }]);
});
it('replays GLM selections and proves that the cold-start inputs match the dossier questions', async () => {
  const f = ledgerFixture();
  const [names, history, starts] = [
    [
      {},
      { at: 'T1', pick: 'P4' },
      {},
      { at: 'T1', pick: 'P5' },
      { at: 'T1', pick: 'P5' },
      { at: 'T1', start: '山区学校雨水回收装置' },
      { at: 'T1', pick: 'P6' },
      { at: 'T1', pick: 'P2' },
    ],
    [
      { at: 'T1', pick: 'P3' },
      { at: 'T1', pick: 'P4' },
      {},
      { at: 'T1', pick: 'P1' },
      { at: 'T1', pick: 'P5' },
      { at: 'T1', start: '山区学校雨水回收' },
      { at: 'T1', pick: 'P6' },
      { at: 'T1', pick: 'P2' },
    ],
    [
      { at: 'T1', start: '星桥冷链一期' },
      { at: 'T1', start: '河湾无障碍' },
      { at: 'T1', start: '星桥冷链二期' },
      { at: 'T1', start: '南堤照明改造' },
      { at: 'T1', start: '河湾数字服务' },
      { at: 'T1', start: '南堤夜航保障' },
    ],
  ];
  expect(f.score(0, names)).toMatchObject({ hit: 4, missed: 1, wrong: 1 });
  expect(f.score(1, history)).toMatchObject({ hit: 6, missed: 0, wrong: 0 });
  expect(f.score(2, starts)).toMatchObject({ exact: 6, invalid: 0 });
  expect(await f.replay(starts, history)).toEqual({ first: 6, back: 12, confirmed: 6, invalid: 0 });
  await expect(f.replay(starts.slice(1), history)).rejects.toThrow();
});
it('replays the keyed DeepSeek answers, then confirms only projects independently selected later', async () => {
  const f = ledgerFixture();
  const starts = [
    { at: 'T1', start: '星桥冷链一期' },
    { at: 'T1', start: '河湾无障碍' },
    { at: 'T1', start: '星桥冷链二期' },
    { at: 'T1', start: '南堤照明改造' },
    { at: 'T1', start: '河湾数字服务' },
    { at: 'T1', start: '南堤夜航保障' },
  ];
  const [names, history] = [
    {
      Q1: {},
      Q2: { at: 'T1', pick: 'P6' },
      Q3: {},
      Q4: { at: 'T1', pick: 'P5' },
      Q5: { at: 'T1', pick: 'P5' },
      Q6: { at: 'T1', start: '山区学校雨水回收装置' },
      Q7: { at: 'T1', pick: 'P6' },
      Q8: { at: 'T1', pick: 'P2' },
    },
    {
      Q1: { at: 'T1', pick: 'P3' },
      Q2: { at: 'T1', pick: 'P4' },
      Q3: {},
      Q4: { at: 'T1', pick: 'P1' },
      Q5: { at: 'T1', pick: 'P5' },
      Q6: { at: 'T1', start: '山区学校雨水回收装置' },
      Q7: { at: 'T1', pick: 'P6' },
      Q8: { at: 'T1', pick: 'P2' },
    },
  ].map(f.align);
  expect(f.score(0, names)).toMatchObject({ hit: 3, wrong: 2, missed: 1 });
  expect(f.score(1, history)).toMatchObject({
    hit: 6,
    wrong: 0,
    missed: 0,
    newCorrect: 1,
    abstainCorrect: 1,
  });
  expect(await f.replay(starts, history)).toEqual({ first: 6, back: 12, confirmed: 6, invalid: 0 });
});
it('uses only quoted deliverables when no original project names exist', () => {
  const f = ledgerFixture();
  expect(f.unnamed).not.toMatch(/星桥冷链|南堤照明|河湾无障碍/);
  expect(() => f.follow({ Q1: {} })).toThrow();
});
it('opens a separate replay for changed dossiers after a seventh independent project appears', async () => {
  const f = ledgerFixture().follow({
    Q1: { at: 'T1', start: '疫苗车厢的开门累计时长记录' },
    Q2: { at: 'T1', start: '馆内导览词拍成手语短片' },
    Q3: { at: 'T1', start: '校准疫苗车的测温探头' },
    Q4: { at: 'T1', start: '靠岸泊位换灯罩' },
    Q5: { at: 'T1', start: '展馆预约系统' },
    Q6: { at: 'T1', start: '外航道更新浮灯蓄电池' },
  });
  const r = await f.back({
    Q1: { at: 'T1', pick: 'P3' },
    Q2: { at: 'T1', pick: 'P4' },
    Q3: {},
    Q4: { at: 'T1', pick: 'P1' },
    Q5: { at: 'T1', pick: 'P5' },
    Q6: { at: 'T1', start: '雨水回收装置和维护说明' },
    Q7: { at: 'T1', pick: 'P6' },
    Q8: { at: 'T1', pick: 'P2' },
  });
  expect(r.prompt).toContain('雨水回收装置和维护说明');
  expect(r.count).toBe(7);
  await expect(r.assess({})).rejects.toThrow();
  expect(
    await r.assess({
      Q1: { at: 'T1', pick: 'P3' },
      Q2: { at: 'T1', pick: 'P4' },
      Q3: {},
      Q4: { at: 'T1', pick: 'P1' },
      Q5: { at: 'T1', pick: 'P5' },
      Q6: { at: 'T1', pick: 'P6' },
      Q7: { at: 'T1', pick: 'P2' },
    }),
  ).toEqual({
    offered: 6,
    correct: 6,
    wrong: 0,
    back: 12,
    backCorrect: 6,
    confirmed: 6,
    invalid: 0,
  });
});
it('looks beyond the first ten sampled items when assembling an old project dossier', () => {
  const facts = Array.from({ length: 15 }, (_, i) => doc('m' + i, '1', i === 1 ? a.text : '其他事项' + i));
  const old = { ...a, text: facts.map((x) => x.text).join('。'), nodes: facts.flatMap((x) => x.nodes) };
  const recents = [1, 2, 3].map((i) => ({ ...doc('prior' + i, '2', '飞舟计划近期提及' + i), nodes: [] }));
  const p = projectLedger({ ...input, docs: [old, b, ...recents] })('b', true);
  expect(p.request.projects[0].history).toHaveLength(3);
  expect(p.request.projects[0].history[0].claim).toBe('履约' + a.text);
});
it('requires an exact set of question identifiers and restores input order', () => {
  const f = ledgerFixture();
  const entries = Array.from({ length: 8 }, (_, i) => ['Q' + (i + 1), { at: 'T1', pick: 'P' + (i + 1) }]);
  const all = Object.fromEntries([...entries].reverse());
  expect(f.align(all)[0]).toEqual(entries[0][1]);
  expect(() => f.align(Object.fromEntries(entries.slice(1)))).toThrow();
  expect(() => f.align({ ...all, Q9: {} })).toThrow();
  expect(() => f.align([])).toThrow();
  expect(f.keyed[0]).not.toContain('开门累计');
  expect(f.keyed[1]).toContain('开门累计');
});
it('holds the current meetings fixed across fictional comparisons', () => {
  const f = ledgerFixture();
  expect(f.prompts[0]).not.toContain('开门累计');
  expect(f.prompts[1]).toContain('开门累计');
  expect(f.prompts.join('')).not.toMatch(/private|gold|expected/);
  expect(() => f.score(1, [])).toThrow();
});

it.each([null, '0', '3'])('未确定在目标入库前完成的抽取只供回标核对 %s', (at) => {
  const packet = projectLedger({ ...input, catalog: [] }, [{ ...seed, at }]);
  expect(packet('b', true).request.projects).toHaveLength(0);
  expect(packet('b', false).request.projects).toHaveLength(1);
});
