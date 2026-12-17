import { it, expect } from 'vitest';
import { projectRecall } from '../../../src/modules/meeting-notes/scope/projectRecall.js';
import type { LanguageInput } from '../../../src/modules/meeting-notes/scope/projectLanguage.js';
import { recallStudy } from '../../../scripts/knowledge/meeting-project-recall.js';

function data(): LanguageInput {
  const workspace = 'w';
  const docs = Array.from({ length: 13 }, (_, i) => {
    const day = '2026-01-' + String(i + 1).padStart(2, '0');
    const text =
      (i % 2
        ? '晨光商行敲定排练的剧本。\n\n晨光商行交付舞台设计，排练儿童剧。'
        : '晨光商行敲定船体涂层。\n\n晨光商行交付舱底防水涂层，安排船坞维修。') +
      '第' +
      i +
      '批。';
    const when = day + 'T04:00:00.000000Z';
    return { workspace, id: String(i), when, day, text, nodes: [] };
  });
  const runs = docs.map((d) => ({
    workspace,
    meeting: d.id,
    runId: 'r' + d.id,
    at: d.day + 'T04:01:00.000000Z',
    first: true,
    last: true,
  }));
  return {
    workspace,
    docs,
    runs,
    finished: new Map(runs.map((r) => [r.meeting, r.at])),
    anchors: [],
    deny: new Set(),
    subjects: docs.flatMap((d, i) =>
      d.text.split('\n\n').map((quote, j) => ({
        workspaceId: workspace,
        meetingId: d.id,
        runId: runs[i].runId,
        id: d.id + '-' + j,
        subject: '晨光商行',
        entity: 'company',
        entityType: 'company' as const,
        predicate: j ? '交付' : '敲定',
        object: j ? '成果' : '设计',
        turns: [j + 1],
        quote,
        createdAt: runs[i].at,
      })),
    ),
    catalog: ['甲组', '乙组'].map((name, i) => ({
      id: 'p' + i,
      workspace,
      name,
      status: 'active',
      kind: 'project' as const,
      createdAt: '2025',
    })),
    refs: docs.map((d, i) => ({
      meetingId: d.id,
      scopeId: 'p' + (i % 2),
      kind: 'project',
      boundAt: d.day + 'T05:00:00.000000Z',
    })),
  };
}
function last(x = data(), first = true, held = false) {
  return projectRecall(x)(first, held).find((t) => t.meeting === '12')!;
}
it('learns work from independently bound examples when both projects have the same company and no literal names', () => {
  expect(last()).toMatchObject({
    body: 'p0',
    work: 'p0',
    actor: 'p0',
    shared: true,
    sources: 12,
    stage: true,
  });
  expect(last().directory).toBeUndefined();
  expect(last().strong).toBe('p0');
});
it('never learns from the answer or duplicates, including a denied answer', () => {
  const x = data();
  const initial = last(x);
  x.refs[12].scopeId = 'p1';
  expect(last(x)).toEqual(initial);
  x.docs[0].family = '12';
  x.docs[1].text = x.docs[12].text;
  expect(last(x).sources).toBe(10);
  x.deny = new Set(['12:p0']);
  expect(last(x).actor).toBeUndefined();
  expect(last(x).strong).toBeUndefined();
});
it.each([
  'foreign',
  'copy',
  'duplicate',
  'denied',
  'late',
  'sameDay',
  'conflict',
  'missing',
  'futureScope',
  'wrongClock',
] as const)('rejects %s examples', (mode) => {
  const x = data();
  if (mode === 'foreign') x.docs[0].workspace = 'else';
  if (mode === 'copy') x.docs[0].family = '12';
  if (mode === 'duplicate') x.docs[0].text = x.docs[12].text;
  if (mode === 'denied') x.deny = new Set(['0:p0']);
  if (mode === 'late') x.refs[0].boundAt = x.docs[12].when;
  if (mode === 'sameDay') x.docs[0].day = x.docs[12].day;
  if (mode === 'conflict') x.refs.push({ ...x.refs[0], scopeId: 'p1' });
  if (mode === 'missing') x.docs[0].day = '';
  if (mode === 'futureScope') x.catalog[0].createdAt = x.docs[12].when;
  if (mode === 'wrongClock') x.refs[0].boundAt = '2024';
  expect(last(x).sources).toBe(mode === 'futureScope' ? 6 : 11);
  if (mode === 'late') expect(last(x, false).sources).toBe(12);
});
it('keeps every version of a shared feedback hour outside both model fitting and inference', () => {
  const x = data();
  x.refs[1].boundAt = x.refs[12].boundAt;
  expect(last(x, false, true).sources).toBe(11);
  x.refs[12].boundAt = 'invalid';
  expect(last(x, false, true).sources).toBe(0);
});
it.each(['turn', 'ambiguous', 'late', 'identity', 'missingRun', 'foreign', 'stale'] as const)(
  'drops %s actor evidence without inventing another subject',
  (mode) => {
    const x = data(),
      f = x.subjects.at(-1)!;
    if (mode === 'turn') f.turns = [1];
    if (mode === 'ambiguous') x.subjects.push({ ...f, id: 'other', entity: 'other' });
    if (mode === 'late') f.createdAt = '2030';
    if (mode === 'identity') f.entity = 'other';
    if (mode === 'missingRun') x.runs.pop();
    if (mode === 'foreign') f.workspaceId = 'else';
    if (mode === 'stale') f.runId = 'stale';
    expect(last(x).shared).toBe(false);
  },
);
it('excludes absent first results and ignores later versions and raw order', () => {
  const x = data(),
    before = last(x);
  x.docs.reverse();
  x.refs.reverse();
  x.subjects.reverse();
  x.catalog.reverse();
  expect(last(x)).toEqual(before);
  x.finished = new Map();
  expect(last(x)).toBeUndefined();
  expect(last(x, false).actor).toBe('p0');
});
it('reports changes only after freezing a fixed baseline, redacting names and assignments', () => {
  const x = data(),
    base = { first: [{ meeting: '12', scope: 'p1' }], back: [] };
  const r = recallStudy(x, base);
  expect(r.first.baseline.project.conflict).toBe(1);
  expect(r.first.actor.covered).toBeLessThanOrEqual(13);
  expect(r.first.actor.gain.conflict).toBe(0);
  expect(r.back.actor.gain.hit).toBe(13);
  expect(r.back.shared.total).toBe(13);
  expect(r.back.unnamed).toMatchObject({ total: 13, available: 13, actor: { hit: 13 }, shared: 13 });
  x.catalog[0].aliases = ['船坞'];
  x.catalog[1].name = '儿童剧';
  expect(recallStudy(x, base).back.unnamed.total).toBe(0);
  expect(JSON.stringify(r)).not.toMatch(/晨光商行|甲组|p0|涂层/);
});
