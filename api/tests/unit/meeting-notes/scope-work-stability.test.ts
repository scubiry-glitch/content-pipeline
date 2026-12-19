import { independentProjects } from '../../../src/modules/meeting-notes/scope/projectProof.js';
import type { LanguageInput } from '../../../src/modules/meeting-notes/scope/projectLanguage.js';
import { residualStudy } from '../../../experiments/scope/meeting-project-residual.js';
import { it, expect } from 'vitest';
import { stableWork, errorPairs } from '../../../experiments/scope/meeting-work-stability.js';
const examples = Array.from({ length: 6 }, (_, j) => ({
  j,
  day: String(j),
  batch: String(j % 3),
  id: j < 3 ? 'a' : 'b',
}));
const scores = (x: number[]) => Float64Array.from(x);
const decision = scores([0.7, 0.6, 0.5, 0.1, 0.1, 0.05]),
  commitment = scores([0.5, 0.6, 0.7, 0.02, 0.03, 0.01]);
const weights = (ids: number[], q: Float64Array) => Float64Array.from(ids.map((i) => q[i]));
it('holds out whole registration batches for both work channels', () => {
  const omitted: number[][] = [];
  expect(
    stableWork('a', examples, decision, commitment, (ids, q) => {
      omitted.push(ids);
      return weights(ids, q);
    }),
  ).toBe(true);
  expect(omitted).toHaveLength(6);
  expect(
    omitted.every((ids) => ids.length === 4 && new Set(ids.map((j) => examples[j].batch)).size === 2),
  ).toBe(true);
});
it.each([
  'oneBatch',
  'unrecorded',
  'sameDay',
  'noOther',
  'oneAnchor',
  'contradiction',
  'tie',
  'missing',
  'negative',
  'bad',
])('never trusts %s support', (mode) => {
  const data = structuredClone(examples),
    d = decision.slice(),
    c = commitment.slice();
  if (mode === 'oneBatch') data.slice(0, 3).forEach((r) => (r.batch = 'x'));
  if (mode === 'unrecorded') data[0].batch = '';
  if (mode === 'sameDay') data[1].day = data[0].day;
  if (mode === 'noOther') data.splice(3);
  if (mode === 'oneAnchor') c.set([1, 0.05, 0.05, 0.2, 0.2, 0.2]);
  if (mode === 'contradiction') d.set([0, 0, 0, 1, 1, 1]);
  if (mode === 'tie') c.fill(1);
  if (mode === 'missing') d.fill(0);
  if (mode === 'negative') c[1] = -0.01;
  if (mode === 'bad') d[4] = NaN;
  expect(stableWork('a', data, d, c, weights)).toBe(false);
});
function fixture(): LanguageInput {
  const workspace = 'mine';
  const decision = '调整退潮预报窗口',
    commitment = '整理海堤沉降曲线';
  const docs = [
    decision + '。\n\n' + commitment + '。\n\n上次的经费单独结算。',
    ...['潮汐预警', '复测', '会审', '收尾'].map((t) => decision + '。' + commitment + '。' + t + '。'),
    '储备放映器材，幕布验收。',
    '水幕电影节开幕。',
    '幕布装好，电影设备验收。',
  ].map((text, i) => ({
    workspace,
    id: 'm' + i,
    day: '2026-01-0' + (i + 1),
    when: i ? '2026-02-01T00:00:00.000000Z' : '2026-03-01T00:00:00.000000Z',
    text,
    nodes: [] as LanguageInput['docs'][number]['nodes'],
  }));
  docs[0].nodes = [decision, commitment].map((text, i) => {
    const kind = i ? 'mn.commitment' : 'mn.decision';
    return { key: kind + ':x', kind, text, quote: text, sourceText: text, originalAction: true };
  });
  return {
    workspace,
    docs,
    subjects: [],
    runs: [],
    deny: new Set(),
    finished: new Map([['m0', docs[0].when]]),
    anchors: docs[0].nodes.map((n, i) => ({
      workspace,
      key: n.key,
      turns: [i + 1],
      meeting: 'm0',
      at: docs[0].when,
    })),
    catalog: ['潮汐预测', '电影展映'].map((name, i) => ({
      workspace,
      id: i ? 'b' : 'a',
      name,
      kind: 'project',
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000000Z',
    })),
    refs: docs.slice(1).map((d, i) => ({
      meetingId: d.id,
      kind: 'project',
      scopeId: i < 4 ? 'a' : 'b',
      boundAt: '2026-02-0' + (i + 2) + 'T00:00:00.000000Z',
    })),
  };
}

const run = (x: LanguageInput) => residualStudy(x, { first: [], back: [] });
it('grades work without using names and never relaxes automatic attribution', () => {
  const x = fixture();
  expect(independentProjects(x, true).has('m0')).toBe(false);
  expect(run(x).first.work.stable.gain.unknown).toBe(1);
  x.refs.push({ meetingId: 'm0', kind: 'project', scopeId: 'b', boundAt: '2026-03-02T00:00:00.000000Z' });
  const stats = run(x).first.work;
  expect(stats.stable.gain.conflict).toBe(1);
  expect(stats.unnamed.gain.conflict).toBe(1);
  expect(stats.learnableGaps.total).toBe(1);
  expect(stats.paired).toMatchObject({ total: 1, bothWrong: 1, sameWrong: 1 });
  expect(JSON.stringify(stats)).not.toMatch(/潮汐|电影|m0/);
});
it.each(['singleBatch', 'wrongWorkspace', 'late', 'missing', 'denied', 'lostDay', 'sameTurn'])(
  'rejects %s support',
  (mode) => {
    const x = fixture();
    if (mode === 'singleBatch') x.refs.forEach((r) => (r.boundAt = x.refs[0].boundAt));
    if (mode === 'wrongWorkspace') x.anchors[1].workspace = 'elsewhere';
    if (mode === 'late') x.refs.slice(0, 4).forEach((r) => (r.boundAt = x.docs[0].when));
    if (mode === 'missing') x.docs[0].nodes[0].originalAction = false;
    if (mode === 'denied') x.deny = new Set(['m0:a']);
    if (mode === 'lostDay') x.docs.slice(1, 5).forEach((d) => (d.day = x.docs[0].day));
    if (mode === 'sameTurn') x.anchors[1].turns = [1];
    expect(run(x).first.work.stable.gain.unknown).toBe(0);
  },
);

it('separates one-sided, shared and different errors from missing or ambiguous references', () => {
  const rows = ['aa', 'ab', 'ba', 'bb', 'bc', 'ac', 'ab', 'a'].map(([decision, commitment], i) => ({
    meeting: String(i),
    decision,
    commitment,
  }));
  const refs = [0, 1, 2, 3, 4, 6, 7, 0].map((i) => ({ meetingId: String(i), scopeId: 'a' }));
  refs.push({ meetingId: '6', scopeId: 'b' });
  expect(errorPairs(rows, refs)).toEqual({
    total: 5,
    bothRight: 1,
    decisionOnlyWrong: 1,
    commitmentOnlyWrong: 1,
    bothWrong: 2,
    sameWrong: 1,
    noReference: 1,
    ambiguous: 1,
  });
});
it('excludes previously covered meetings from gains and the paired gap sample', () => {
  const x = fixture();
  x.refs.push({ meetingId: 'm0', kind: 'project', scopeId: 'a' });
  const report = residualStudy(x, { first: [{ meeting: 'm0', scope: 'a' }], back: [] }).first.work;
  expect(report.stable.alone.hit).toBe(1);
  expect(report.stable.gain.hit).toBe(0);
  expect(report.paired.total).toBe(1);
  expect(report.gaps.total).toBe(0);
});
it('checks name fragments only after fixing the work prediction', () => {
  const x = fixture();
  x.catalog[0].name = '海堤维护';
  const report = run(x).first.work;
  expect(report.stable.gain.unknown).toBe(1);
  expect(report.unnamed.gain.unknown).toBe(0);
});
it('removes the entire feedback hour in the extra holdout but never uses it in normal prediction', () => {
  const x = fixture();
  x.refs.slice(0, 2).forEach((r) => (r.boundAt = x.refs[0].boundAt));
  x.refs.push({ meetingId: 'm0', kind: 'project', scopeId: 'a', boundAt: x.refs[0].boundAt });
  const report = run(x);
  expect(report.back.work.stable.gain.hit).toBe(1);
  expect(report.heldBack.work.stable.gain.hit).toBe(0);
});
it('makes the same choices if sources, catalog and feedback are reversed', () => {
  const x = fixture(),
    before = run(x).first.work;
  x.docs.reverse();
  x.refs.reverse();
  x.catalog.reverse();
  expect(run(x).first.work).toEqual(before);
});

it('does not use different registration hours on identical versions as independent support', () => {
  const x = fixture();
  for (const i of [1, 2]) {
    x.docs.push({ ...x.docs[i], id: 'copy' + i });
    x.refs.push({ ...x.refs[i - 1], meetingId: 'copy' + i, boundAt: '2026-02-10T09:00:00.000000Z' });
  }
  const stats = run(x).first.work;
  expect(stats.agreement.gain.unknown).toBe(1);
  expect(stats.stable.gain.unknown).toBe(0);
});
it('leaves the stress test unchanged when there are no related meetings', () => {
  const x = fixture();
  const { first, back, unlinkedBack } = residualStudy(
    x,
    { first: [], back: [] },
    { nodes: [], edges: [], records: [] },
  );
  expect(first.work.stable.gain.unknown).toBe(1);
  expect(unlinkedBack?.work).toEqual(back.work);
});

it('stratifies after prediction to avoid treating missing project history as a classification failure', () => {
  const x = fixture();
  x.catalog.push({ ...x.catalog[0], id: 'c', name: '圩堤巡查' });
  x.refs.push({ meetingId: 'm0', kind: 'project', scopeId: 'c' });
  const report = run(x).first.work;
  expect(report.gaps.sameWrong).toBe(1);
  expect(report.learnableGaps.total).toBe(0);
  expect(report.stable.gain.conflict).toBe(1);
});
