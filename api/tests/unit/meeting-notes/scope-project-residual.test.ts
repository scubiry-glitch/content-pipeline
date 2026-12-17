import { it, expect } from 'vitest';
import { residualIndex, ridgeWeights } from '../../../src/modules/meeting-notes/scope/projectResidual.js';
import { residualStudy } from '../../../scripts/knowledge/meeting-project-residual.js';
import type { LanguageInput } from '../../../src/modules/meeting-notes/scope/projectLanguage.js';

const ws = 'w',
  a = '更换船舱底部的防水涂层',
  b = '排练儿童剧的谢幕动作';
function data(): LanguageInput {
  const docs = [a, a + '并交付照片', b, b + '和道具清单'].map((text, i) => ({
    workspace: ws,
    id: String(i),
    when: i ? '10' : '30',
    day: '2026-02-0' + (i + 1),
    text: text + '。\n\n独立发言' + i,
    nodes: [],
    family: String(i),
  }));
  return {
    workspace: ws,
    docs,
    anchors: [],
    subjects: [],
    runs: [],
    finished: new Map(docs.map((d) => [d.id, d.id === '0' ? '35' : '13'])),
    catalog: ['船舱', '剧场'].map((name, i) => ({
      workspace: ws,
      id: 'p' + i,
      kind: 'project' as const,
      name,
      status: 'active',
      createdAt: '01',
    })),
    deny: new Set(),
    refs: docs.map((d, i) => ({
      meetingId: d.id,
      kind: 'project',
      scopeId: i < 2 ? 'p0' : 'p1',
      boundAt: i ? '20' : '40',
    })),
  };
}
function pick(x = data(), first = true, held = false) {
  return residualIndex(x)(first, held).find((t) => t.meeting === '0');
}
function stage(x: LanguageInput) {
  x.runs = [{ workspace: ws, meeting: '0', runId: 'r', first: true, last: true, at: '35' }];
  x.subjects = [
    {
      workspaceId: ws,
      meetingId: '0',
      runId: 'r',
      id: 'f',
      entity: 'e',
      entityType: 'company',
      subject: '商行',
      predicate: '负责',
      object: '涂层',
      createdAt: '34',
      quote: a,
      turns: [1],
    },
  ];
  x.docs[0].text += '\n\n商行负责验收。';
  return x;
}
it('solves the regularized system and does not duplicate correlated evidence', () => {
  const K = [Float64Array.of(1, 1), Float64Array.of(1, 1)];
  const w = ridgeWeights(K, [0, 1], Float64Array.of(1, 1));
  expect(w[0]).toBeCloseTo(1 / 2.3);
  expect(w[1]).toBeCloseTo(w[0]);
  expect([...ridgeWeights(K, [1], new Float64Array(2))]).toEqual([0]);
});
it('recovers a one-example project without the target label or a title match', () => {
  const x = data();
  x.catalog[0].name = '蓝桥';
  x.refs = x.refs.filter((r) => r.meetingId !== '0');
  expect(pick(x)).toMatchObject({ sources: 3, nearest: 'p0', ridge: 'p0', joint: 'p0', few: 'p0' });
  expect(pick(x)?.name).toBeUndefined();
});
it('uses actual feedback rather than fitting the directory as a second vote', () => {
  const x = data();
  x.catalog[1].name = '防水涂层';
  x.docs[1].text = x.docs[1].text.replace('船舱', '船仓');
  x.docs[0].text = x.docs[0].text.replace('船舱', '船仓');
  expect(pick(x)?.name).toBe('p1');
  expect(pick(x)?.ridge).toBe('p0');
  expect(pick(x)?.stable).toBeUndefined();
});
it('the target and other versions supply neither positive nor negative labels', () => {
  const x = data();
  const actual = pick(x, false);
  x.refs[0].scopeId = 'p1';
  expect(pick(x, false)).toEqual(actual);
  x.docs.push({ ...x.docs[0], id: 'copy', when: '05', text: '另外一份材料' });
  x.refs.push({ ...x.refs[0], meetingId: 'copy', boundAt: '12' });
  expect(pick(x, false)).toEqual(actual);
});
it.each([
  'future',
  'pending',
  'sameDay',
  'copy',
  'denied',
  'foreign',
  'badTime',
  'conflicting',
  'blank',
  'copiedBody',
] as const)('withholds a %s training source', (mode) => {
  const x = data();
  if (mode === 'future') x.docs[1].when = '30';
  if (mode === 'pending') x.refs[1].boundAt = '30';
  if (mode === 'sameDay') x.docs[1].day = x.docs[0].day;
  if (mode === 'copy') x.docs[1].family = '0';
  if (mode === 'denied') x.deny = new Set(['1:p0']);
  if (mode === 'foreign') x.docs[1].workspace = 'foreign';
  if (mode === 'badTime') x.refs[1].boundAt = '09';
  if (mode === 'conflicting') x.refs.push({ ...x.refs[1], scopeId: 'p1' });
  if (mode === 'blank') x.docs[1].text = '<!--' + a + '-->';
  if (mode === 'copiedBody') x.docs[1].text = x.docs[0].text;
  expect(pick(x)?.sources).toBe(2);
  expect(pick(x)?.ridge).toBeUndefined();
});
it('never borrows later feedback for arrival and admits it at backfill', () => {
  const x = data();
  x.refs[1].boundAt = '31';
  expect(pick(x)?.ridge).toBeUndefined();
  expect(pick(x, false)?.ridge).toBe('p0');
  x.catalog[0].createdAt = '30';
  expect(pick(x)?.name).toBeUndefined();
  x.finished = new Map();
  expect(pick(x)).toBeUndefined();
  expect(pick(x, false)?.ridge).toBe('p0');
});
it('withholds a complete feedback hour including feedback of another version', () => {
  const x = data();
  x.refs.forEach((r, i) => (r.boundAt = '2026-02-01T0' + (i < 2 ? 1 : 2) + ':00:00.000000Z'));
  expect(pick(x, false)?.ridge).toBe('p0');
  expect(pick(x, false, true)?.sources).toBe(2);
  x.refs[1].boundAt = '2026-02-01T03:00:00.000000Z';
  expect(pick(x, false, true)?.ridge).toBe('p0');
});
it('uses the direct speaker evidence from this Stage run and excludes later facts', () => {
  const x = stage(data());
  expect(pick(x)?.stage).toBe('p0');
  expect(pick(x)?.stable).toBe('p0');
  x.subjects[0].createdAt = '36';
  expect(pick(x)?.stage).toBeUndefined();
});
it.each(['other', 'quote', 'lateRun', 'anchor', 'cross', 'missingName'] as const)(
  'rejects %s in a subject witness',
  (mode) => {
    const x = stage(data());
    if (mode === 'other') x.subjects[0].runId = 'r2';
    if (mode === 'quote') x.subjects[0].quote = b;
    if (mode === 'lateRun') x.runs[0].at = '40';
    if (mode === 'anchor') x.subjects[0].turns = [2];
    if (mode === 'cross') x.subjects[0].workspaceId = 'other';
    if (mode === 'missingName') x.docs[0].text = a;
    expect(pick(x)?.stage).toBeUndefined();
  },
);
it('applies target veto without promoting a runner-up', () => {
  const x = stage(data());
  x.deny = new Set(['0:p0']);
  for (const key of ['name', 'ridge', 'joint', 'nearest', 'stage', 'stable'] as const)
    expect(pick(x)?.[key]).toBeUndefined();
});
it('is order-independent and reports anonymous incremental results without counting the baseline twice', () => {
  const x = stage(data());
  const ref = pick(x);
  x.docs.reverse();
  x.refs.reverse();
  x.catalog.reverse();
  expect(pick(x)).toEqual(ref);
  x.finished = new Map([['0', '35']]);
  const row = { meeting: '0', scope: 'p0' };
  const result = residualStudy(x, { first: [row], back: [] });
  expect(result.first.joint.gain.hit).toBe(0);
  expect(result.first.joint.alone.hit).toBe(1);
  expect(JSON.stringify(result)).not.toMatch(/船舱|商行|p0/);
});
it('stratifies by the held-out reference support only after prediction', () => {
  const x = data();
  x.finished = new Map([['0', '35']]);
  const tally = () => residualStudy(x, { first: [], back: [] }).first.support;
  expect(tally().few).toMatchObject({ total: 1, ridge: 1, joint: 1 });
  x.refs[0].scopeId = 'unknown';
  expect(tally().few.total).toBe(0);
  x.refs[0].scopeId = 'p0';
  x.refs[1].boundAt = '31';
  expect(tally().none).toMatchObject({ total: 1, ridge: 0, joint: 1 });
});
it('scores only confirmed, non-excluded reference cases in the manual cross-check', () => {
  const x = data();
  x.finished = new Map([['0', '35']]);
  x.refs[0].confirmed = true;
  const report = () => residualStudy(x, { first: [], back: [] }).first.joint.manual;
  expect(report().hit).toBe(1);
  x.refs[0].scopeId = 'p1';
  x.deny = new Set(['0:p1']);
  expect(report().unknown).toBe(0);
});
it('shrinks a correction when the label has no supporting examples', () => {
  const x = data();
  x.refs[1].boundAt = '31';
  expect(pick(x)?.weighted).toBe('p0');
  x.catalog[0].name = '蓝桥';
  expect(pick(x)?.weighted).toBeUndefined();
});
it('respects a tie between indistinguishable projects before applying exclusions', () => {
  const x = data();
  x.catalog[1].name = x.catalog[0].name;
  x.refs = [];
  x.deny = new Set(['0:p0']);
  expect(pick(x)?.name).toBeUndefined();
  expect(pick(x)?.joint).toBeUndefined();
  expect(pick(x)?.weighted).toBeUndefined();
});
