import { reviewStudy } from '../../../experiments/scope/meeting-review.js';
import { reviewFixture } from '../../../experiments/scope/meeting-review-fixture.js';
import { it, expect } from 'vitest';
import { workIndex, inferWork, type WorkDoc } from '../../../src/modules/meeting-notes/scope/stageWork.js';
import { workRetrieval } from '../../../experiments/scope/meeting-work-cases.js';
import { reviewStarts, type Reviewer } from '../../../src/modules/meeting-notes/scope/workReview.js';

function doc(id: string, when: string, lines: string[]): WorkDoc {
  return {
    workspace: 'w',
    id,
    when,
    goals: [],
    title: '例会',
    text: lines.join('。'),
    nodes: lines.map((quote, i) => ({
      key: id + i,
      quote,
      kind: 'mn.commitment',
      sourceText: quote,
      originalAction: true,
      actor: 'private-person',
    })),
  };
}
const past = doc('old-id', '1', ['样品展览', '冷库断电报警器复测']);
const current = doc('new-id', '2', ['冷库断电报警器复测第二版', '交付独立苗圃规划图']);
const data = { workspace: 'w', docs: [past, current], catalog: [], deny: new Set<string>() };
const seed = (at: string, start: string) => ({ at, start, kind: 'project' });
const encode = async (texts: string[]) => texts.map((t) => [t.includes('冷库') ? [1, 0] : [0, 1]]);
it('constructs only fictional requests and scores the cited work, including a reorder control', async () => {
  const f = await reviewFixture(encode);
  expect(f.prompts).toHaveLength(2);
  expect(f.prompts.join('')).not.toMatch(/fiction-id|private-person|expected/);
  expect(() => f.score(0, [])).toThrow();
  expect(f.score(0, Array(6).fill({ uncertain: true }))).toMatchObject({ recovered: 0, merged: 0, held: 6 });
});
it('replays the two fixed GLM responses for the three retrieved actions and three new commissions', async () => {
  // Mock only the three winning ranks observed with the local encoder.
  const f = await reviewFixture(async (texts) =>
    texts.map((t) => [[Number(/值班指南|交接手册/.test(t)), Number(/低温/.test(t)), Number(/航标/.test(t))]]),
  );
  const answers = [
    [
      { same: 'A1' },
      { independent: true },
      { same: 'A1' },
      { independent: true },
      { same: 'A1' },
      { independent: true },
    ],
    [
      { same: 'A5' },
      { independent: true },
      { same: 'A5' },
      { independent: true },
      { same: 'A5' },
      { independent: true },
    ],
  ];
  for (const [i, rows] of answers.entries()) {
    expect(f.score(i, rows)).toEqual({
      available: 3,
      recovered: 3,
      preserved: 3,
      wrong: 0,
      duplicate: 0,
      merged: 0,
      held: 0,
      invalid: 0,
    });
    expect(f.score(i, answers[1 - i])).toMatchObject({ recovered: 0, wrong: 3 });
  }
});
const catalog = ['one', 'two'].map((id) => ({
  workspace: 'w',
  id,
  kind: 'project' as const,
  status: 'active',
  name: id,
  createdAt: '0',
}));
const auto = [{ meeting: 'old-id', scope: 'one' }];
const distractors = Array.from({ length: 6 }, (_, i) => doc('d' + i, '1', ['冷库盘点' + i, '另行事项' + i]));
const trial = {
  ...data,
  docs: [...distractors, past, current],
  catalog,
  isolated: auto,
  base: { first: auto, back: auto },
  refs: [
    { meetingId: 'new-id', scopeId: 'one', kind: 'project' },
    { meetingId: 'old-id', scopeId: 'one', kind: 'project' },
  ],
};
it('scores a frozen new attribution and separately counts gaps, conflicts and no reference', async () => {
  const report = await reviewStudy(trial, encode);
  expect(report.first.baseline.covered).toBe(1);
  expect(report.first.unassigned).toMatchObject({ openFive: 0, byItem: 1, itemFive: 1, extraFive: 1 });
  expect(report.first.actor.added.covered).toBe(1);
  expect(report.first.multiple.added.covered).toBe(0);
  expect(report.first.single.added.project.hit).toBe(1);
  expect(report.first.single.total.covered).toBe(2);
  expect(report.first.unassigned).toMatchObject({ withPrior: 1, withoutPrior: 0, unknown: 6 });
  const changed = await reviewStudy(
    { ...trial, refs: [trial.refs[1], { ...trial.refs[0], scopeId: 'two' }] },
    encode,
  );
  expect(changed.first.single.added.project.conflict).toBe(1);
  expect(changed.first.unassigned.withoutPrior).toBe(1);
  const none = await reviewStudy({ ...trial, refs: [] }, encode);
  expect(none.first.single.added.project.unknown).toBe(1);
  expect(none.first.single.total.covered).toBe(report.first.single.total.covered);
  expect(JSON.stringify(report)).not.toMatch(/old-id|new-id|冷库|private-person/);
});
it('measures directory and independently reachable roots before claiming retrieval success', async () => {
  const { first, back } = await reviewStudy({ ...trial, isolated: [] }, encode);
  expect(first.unassigned).toMatchObject({ directoryReady: 1, anyRoot: 1, attainable: 1, correctRoot: 1 });
  expect(back.single.added.covered).toBe(0);
  expect(back.unassigned).toMatchObject({ directoryReady: 1, anyRoot: 0, attainable: 0, correctRoot: 0 });
  const late = await reviewStudy(
    { ...trial, catalog: catalog.map((t) => ({ ...t, createdAt: '3' })) },
    encode,
  );
  expect(late.first.unassigned.directoryReady).toBe(0);
  expect(late.first.single.added.covered).toBe(0);
});
it('never takes existing bindings for independent model roots and applies rejection at both ends', async () => {
  const empty = await reviewStudy({ ...trial, base: { first: [], back: [] } }, encode);
  expect(empty.first.single.total.covered).toBe(0);
  for (const id of ['old-id', 'new-id']) {
    const r = await reviewStudy({ ...trial, deny: new Set([id + ':one']) }, encode);
    expect(r.first.single.added.covered).toBe(0);
  }
});
const run = async (first: boolean, review: Reviewer, scope = data) =>
  inferWork(
    scope,
    new Map(),
    first,
    async (_mode, r, _prompt) =>
      JSON.stringify(
        r.current.facts[0].quote === '样品展览'
          ? [seed('T2', '东区温控')]
          : [seed('T1', '复测交付'), seed('T2', '苗圃设计')],
      ),
    'prefix',
    review,
  );
it('re-opens only the matching historical item and carries its independent origin into first and backfill', async () => {
  const index = await workRetrieval(data, encode);
  const infer: Reviewer['infer'] = async (q) => {
    expect(JSON.stringify(q)).not.toMatch(/old-id|new-id|private-person|catalog/);
    if (q.current.quote.includes('苗圃')) return '{"uncertain":true}';
    if (q.current.quote.includes('第二版')) {
      expect(q.history[0].quote).toBe('冷库断电报警器复测');
      expect(q.history[0].person).toBe(q.current.person);
      return '{"same":"A1"}';
    }
    return '{"independent":true}';
  };
  const first = await run(true, { rank: index.byFact(true), infer });
  expect(first.picks.map((p) => p.name)).toEqual(['东区温控']);
  expect(first.picks[0].evidence[0].prior?.fact).toBe('old-id1');
  expect(first.pending).toBe(1);
  const back = await run(false, { rank: index.byFact(false), infer });
  expect(back.picks.map((p) => p.name)).toEqual(['东区温控', '东区温控']);
  expect(back.pending).toBe(0);
});
it('refuses invented sources, withheld future claims, copies and foreign data', async () => {
  const other = { ...doc('z', '0', ['冷库']), workspace: 'other' };
  const copy = { ...current, id: 'copy', when: '0' };
  const future = doc('future', '3', ['冷库报警器']);
  const input = { ...data, docs: [past, current, other, copy, future], written: new Map([['old-id1', '9']]) };
  const r = await run(
    true,
    {
      rank: (m) =>
        m !== 'new-id'
          ? []
          : [
              { meeting: 'z', key: 'z0' },
              { meeting: 'future', key: 'future0' },
              { meeting: 'old-id', key: 'old-id1' },
              { meeting: 'copy', key: 'new-id0' },
            ],
      infer: async () => {
        throw Error('unavailable');
      },
    },
    input,
  );
  expect(r.picks).toHaveLength(0);
});
it('does not send another version of an already opened meeting for independent review', async () => {
  const other = { ...past, id: 'copy', when: '1' };
  const prepare = workIndex({ ...data, docs: [past, current, other] });
  const p = prepare(current.id, [past.id], true);
  const raw = JSON.stringify([seed('T1', '复测交付')]);
  const r = await reviewStarts(p, raw, prepare, {
    rank: () => [{ meeting: other.id, key: 'old-id1' }],
    infer: async () => {
      throw Error('duplicate');
    },
  });
  expect(r.raw).toBe(raw);
});
it('cannot validate a forged prior handle by adding a review source', async () => {
  const prepare = workIndex(data);
  const p = prepare(current.id, [], true);
  const raw = JSON.stringify([{ at: 'T2', kind: 'project', same: 'V2' }, seed('T1', '复测交付')]);
  const r = await reviewStarts(p, raw, prepare, {
    rank: () => [{ meeting: past.id, key: 'old-id1' }],
    infer: async () => '{"same":"A1"}',
  });
  expect(JSON.parse(r.raw)[1].same).not.toBe('V2');
  expect(p.sources.has('V2')).toBe(false);
});
it('does not turn invalid reviews or uncertainty into a fresh project', async () => {
  for (const raw of [
    '{}',
    '{"same":"A6"}',
    '{"same":"A1","independent":true}',
    'bad',
    '{"uncertain":true}',
  ]) {
    const r = await run(true, {
      rank: () => [{ meeting: 'old-id', key: 'old-id1' }],
      infer: async () => raw,
    });
    expect(r.pending).toBe(1);
    expect(r.invalid).toBe(raw.includes('uncertain') ? 0 : 2);
    expect(r.picks).toHaveLength(0);
  }
});
