import { traceDossiers } from '../../../scripts/knowledge/meeting-business-links.js';
import { expect, it } from 'vitest';
import { businessMemory } from '../../../src/modules/meeting-notes/scope/businessMemory.js';
import { businessMemoryStudy } from '../../../scripts/knowledge/meeting-business-memory.js';
import type { LanguageInput } from '../../../src/modules/meeting-notes/scope/projectLanguage.js';

function data(): LanguageInput {
  const workspace = 'w';
  const docs = Array.from({ length: 7 }, (_, i) => {
    const day = '2025-03-0' + (i + 1),
      when = day + 'T00:00:00.000000Z';
    return {
      id: '' + i,
      workspace,
      day,
      when,
      text: '朝花厂交付胶片卷轴。批次' + i + '。\n\n朝花厂负责胶片质检。',
      nodes: [],
    };
  });
  const runs = docs.map((d) => ({
    workspace,
    meeting: d.id,
    at: d.day + 'T00:01:00.000000Z',
    runId: 'r' + d.id,
    first: true,
    last: true,
  }));
  return {
    workspace,
    docs,
    runs,
    finished: new Map(runs.map((r) => [r.meeting, r.at])),
    deny: new Set(),
    anchors: [],
    catalog: ['x', 'y', 'z'].map((id, i) => ({
      workspace,
      id,
      name: '档案' + id,
      kind: i === 2 ? 'client' : 'project',
      status: 'active',
      createdAt: '2024-01-01T00:00:00.000000Z',
    })),
    subjects: docs.flatMap((d, i) =>
      d.text.split('\n\n').map((quote, j) => ({
        id: i + '-' + j,
        workspaceId: workspace,
        meetingId: d.id,
        runId: 'r' + i,
        createdAt: runs[i].at,
        subject: '朝花厂',
        entityType: 'company',
        entity: '厂',
        predicate: j ? '负责' : '交付',
        object: '胶片',
        turns: [j + 1],
        quote,
      })),
    ),
    refs: docs.flatMap((d, i) =>
      ['project', 'client'].map((kind) => ({
        kind,
        meetingId: d.id,
        scopeId: kind === 'client' ? 'z' : i >= 5 ? 'y' : 'x',
        boundAt: d.day + 'T02:00:00.000000Z',
      })),
    ),
  };
}
// Keep text embeddings fixed, so only the business clock can distinguish these episodes.
const encode = async (texts: string[]) => texts.map(() => [[1, 0]]);
async function subject(x = data(), first = false, held = false) {
  return (await businessMemory(x, encode))(first, held).find((r) => r.meeting === '3')!;
}
it('keeps a later transfer distinct from the evidence on either side of a historical meeting', async () => {
  const r = await subject();
  expect(r.project).toMatchObject({
    before: 'x',
    after: 'x',
    latest: 'y',
    bracket: 'x',
    grounded: 'x',
    shared: true,
  });
  expect(r.client.grounded).toBe('z');
  const f = await subject(data(), true);
  expect(f.project).toMatchObject({ before: 'x', latest: 'x', grounded: 'x' });
  expect(f.project.after).toBeUndefined();
  expect(f.project.bracket).toBeUndefined();
});
it('does not let a target influence its own retrieval and leaves conflicting dates undecided', async () => {
  const x = data(),
    before = await subject(x);
  x.refs.find((t) => t.meetingId === '3' && t.kind === 'project')!.scopeId = 'y';
  expect(await subject(x)).toEqual(before);
  x.refs.find((t) => t.meetingId === '4' && t.kind === 'project')!.scopeId = 'y';
  const r = await subject(x);
  expect(r.project.after).toBe('y');
  expect(r.project.bracket).toBeUndefined();
  expect(r.project.grounded).toBeUndefined();
});
it.each([
  'missingDay',
  'otherWorkspace',
  'copy',
  'sameDay',
  'lateStage',
  'excluded',
  'multiProject',
  'futureFeedback',
  'futureMeeting',
  'lateCatalog',
  'sameBatch',
  'lateImport',
] as const)('withholds %s evidence in first-arrival memory', async (mode) => {
  const x = data();
  const d = x.docs[2];
  const r = x.refs[4];
  if (mode === 'missingDay') d.day = '';
  if (mode === 'otherWorkspace') d.workspace = 'other';
  if (mode === 'copy') d.family = '3';
  if (mode === 'sameDay') d.day = x.docs[3].day;
  if (mode === 'lateStage')
    x.subjects.filter((s) => s.meetingId === '2').forEach((f) => (f.createdAt = '2030'));
  if (mode === 'excluded') x.deny = new Set(['2:x']);
  if (mode === 'multiProject') x.refs.push({ ...r, scopeId: 'y' });
  if (mode === 'futureFeedback') r.boundAt = x.docs[3].when;
  if (mode === 'futureMeeting') d.day = '2026-03-05';
  if (mode === 'lateCatalog') x.catalog[0].createdAt = x.docs[3].when;
  if (mode === 'sameBatch') x.refs[6].boundAt = r.boundAt;
  if (mode === 'lateImport') d.when = x.docs[3].when;
  const out = await subject(x, true, mode === 'sameBatch');
  expect(out.project.priorSource).not.toBe('2');
});
it('cannot make a choice without a known day, a verified source or distinct projects', async () => {
  const x = data();
  x.docs[3].day = '2025-02-30';
  expect((await subject(x)).project.grounded).toBeUndefined();
  x.docs[3].day = '2025-03-04';
  x.subjects = [];
  expect((await subject(x)).project.before).toBeUndefined();
});
it('does not count duplicates as a second witness, respects vetoes and ignores input order', async () => {
  const x = data();
  x.docs[1].family = '2';
  x.docs[0].family = '2';
  expect((await subject(x, true)).project.grounded).toBeUndefined();
  x.deny = new Set(['3:x']);
  const r = await subject(x);
  expect(r.project.grounded).toBeUndefined();
  x.docs.reverse();
  x.refs.reverse();
  x.subjects.reverse();
  expect(await subject(x)).toEqual(r);
});
it('reports anonymous totals and grades only new proposals on baseline blanks', async () => {
  const x = data(),
    base = { first: [], back: [{ meeting: '3', scope: 'y' }] };
  const report = await businessMemoryStudy(x, base, encode);
  expect(report.back.baseline.project.conflict).toBe(1);
  expect(report.back.both.project.hit).toBeLessThan(report.back.bracketed.project.hit + 1);
  expect(report.back.project.changed).toBeGreaterThan(0);
  expect(JSON.stringify(report)).not.toMatch(/胶片|档案|朝花|2025/);
});
it('never borrows the label of a less relevant revision or lets a future run explain earlier evidence', async () => {
  const x = data();
  x.docs[1].day = x.docs[2].day;
  x.docs[1].family = '2';
  x.refs = x.refs.filter((r) => r.meetingId !== '1');
  expect((await subject(x, true)).project.priorSource).not.toBe('1');
  x.docs[1].family = '1';
  x.runs[2].at = x.docs[3].when;
  x.finished = new Map([[...x.finished.entries()][3], ['2', x.runs[2].at]]);
  expect((await subject(x, true)).project.priorSource).toBeUndefined();
});
it('retains disagreements even if the latest and the most similar preceding meeting have the same project', async () => {
  const x = data();
  x.refs.find((r) => r.meetingId === '4' && r.kind === 'project')!.scopeId = 'y';
  x.refs.find((r) => r.meetingId === '6' && r.kind === 'project')!.scopeId = 'x';
  const r = await businessMemoryStudy(x, { first: [], back: [] }, encode);
  expect(r.back.project.opposed).toBe(
    r.back.project.priorOnly + r.back.project.subsequentOnly + r.back.project.neither,
  );
});
it('compares against the same source pool with the business order hidden and ignores ties at rank two', async () => {
  const x = data();
  expect((await subject(x)).project.nearest).toBeUndefined();
  const rank = await businessMemory(x, async (texts) =>
    texts.map((t) => [[1, Math.abs(Number(t.match(/批次(\d+)/)?.[1]) - 3)]]),
  );
  expect(rank(false).find((r) => r.meeting === '3')!.project.nearest).toBe('x');
});
it('can replay only the original transcript with an intake trigger, never hidden comments or a fabricated analysis', async () => {
  const x = data();
  x.docs[3].text += '<!--藏起来-->';
  x.finished = new Map();
  x.runs = [];
  const predict = await businessMemory(
    x,
    async (texts) => {
      expect(texts.join('')).not.toContain('藏起来');
      return encode(texts);
    },
    new Set(['0', '1', '2', '3']),
  );
  const result = predict(true, false, true);
  expect(result.find((r) => r.meeting === '3')!.project.paired).toBe('x');
  expect(result.find((r) => r.meeting === '4')!.project.paired).toBeUndefined();
  expect(predict(false, false, true).find((r) => r.meeting === '3')!.project.paired).toBe('x');
  expect(predict(false, false, true).find((r) => r.meeting === '3')!.project.grounded).toBeUndefined();
});
it('fails closed when the encoder returns missing or mixed dimensions', async () => {
  await expect(businessMemory(data(), async () => [])).rejects.toThrow(/missing local/);
  await expect(
    businessMemory(data(), async (texts) => texts.map((_, i) => [i ? [0, 1] : [1]])),
  ).rejects.toThrow(/incompatible/);
});
it('scores unnamed meetings only after ranking, including unavailable and missing-date cases', async () => {
  const x = data(),
    base = { first: [], back: [] };
  x.catalog[0].aliases = ['朝花厂'];
  x.docs[6].day = '';
  const r = await businessMemoryStudy(x, base, encode);
  expect(r.back.unnamed.total).toBe(2);
  expect(r.back.unnamed.usable).toBe(1);
  expect(r.back.unnamed.paired).toEqual({ hit: 0, conflict: 0, abstain: 2 });
  expect(r.back.unnamed.available).toBe(2);
});
it('retains both dated witnesses and their availability for review, even when they disagree', async () => {
  const x = data();
  x.refs.find((r) => r.meetingId === '4' && r.kind === 'project')!.scopeId = 'y';
  const sides = (await subject(x)).project.evidence;
  expect(sides).toEqual(
    [2, 4].map((i) => ({
      meeting: String(i),
      day: x.docs[i].day,
      scope: i === 2 ? 'x' : 'y',
      available: x.refs[2 * i].boundAt,
    })),
  );
  expect((await subject(x, true)).project.evidence.map((t) => t.meeting)).toEqual(['1', '2']);
  x.deny = new Set(['3:x']);
  expect((await subject(x)).project.evidence.map((t) => t.meeting)).toEqual(['4']);
});
it('keeps source identities and text inside the workspace, including when the catalogue is empty', async () => {
  const x = data();
  x.docs.push({ ...x.docs[3], id: 'else', workspace: 'other', text: 'foreign text' });
  x.catalog = [];
  const report = await businessMemoryStudy(
    x,
    { first: [], back: [] },
    async (values) => {
      expect(values.join('')).not.toContain('foreign text');
      return encode(values);
    },
    new Set(['else', '3']),
  );
  expect(report.total).toBe(7);
  expect(report.back.bracketed.covered).toBe(0);
  expect(JSON.stringify(report)).not.toMatch(/foreign|2025|朝花|胶片/);
});

const byBatch = async (texts: string[]) => texts.map((t) => [[1, Number(t.match(/批次(\d+)/)?.[1])]]);
async function peers(x = data(), first = true, held = false) {
  const predict = await businessMemory(x, byBatch, new Set(x.docs.map((d) => d.id)));
  return predict(first, held).find((r) => r.meeting === '3')!.links;
}
it('freezes earlier business links before a project or label exists', async () => {
  const x = data();
  const before = await peers(x);
  expect(before).toEqual({ nearest: '2', actor: '2', shortlist: ['2', '1', '0'], pool: ['2', '1', '0'] });
  x.refs = [];
  x.catalog = [];
  x.docs.reverse();
  x.subjects.reverse();
  expect(await peers(x)).toEqual(before);
  expect((await peers(x, false)).nearest).toBe('4');
});
it('retains a semantic link but withholds identity on a conflicting entity', async () => {
  const x = data();
  for (const f of x.subjects.filter((s) => s.meetingId === '2')) f.entity = 'another';
  expect(await peers(x)).toMatchObject({ nearest: '2', actor: '1' });
});
it('abstains on tied leaders, including ties at the shortlist boundary', async () => {
  const x = data();
  const predict = await businessMemory(x, encode);
  const result = predict(false).find((r) => r.meeting === '3')!;
  expect(result.links).toMatchObject({ nearest: undefined, actor: undefined, shortlist: [] });
  expect(result.links.pool).toHaveLength(6);
});
it.each(['same day', 'same family', 'future stage', 'other workspace', 'held feedback'] as const)(
  'excludes %s from anonymous business links',
  async (mode) => {
    const x = data();
    if (mode === 'same day') x.docs[2].day = x.docs[3].day;
    if (mode === 'same family') x.docs[2].family = '3';
    if (mode === 'future stage') {
      x.runs[2].at = x.docs[3].when;
      x.finished = new Map([...x.finished, ['2', x.runs[2].at]]);
    }
    if (mode === 'other workspace') x.docs[2].workspace = 'other';
    if (mode === 'held feedback') x.refs[4].boundAt = x.refs[6].boundAt;
    expect((await peers(x, true, mode === 'held feedback')).shortlist).toEqual(['1', '0']);
  },
);
it('scores unnamed links against future projects only after retrieval and keeps absent references separate', async () => {
  const x = data();
  x.catalog[0].createdAt = '2026-01-01T00:00:00.000000Z';
  const report = await businessMemoryStudy(
    x,
    { first: [], back: [] },
    byBatch,
    new Set(x.docs.map((d) => d.id)),
  );
  expect(report.links.first.unnamed.total).toBe(7);
  expect(report.links.first.unnamed.bodyPool.same).toBe(5);
  expect(report.links.first.unnamed.stagePool.same).toBe(5);
  expect(report.links.first.unnamed.bodyShortlist.same).toBe(5);
  expect(report.links.first.unregistered.total).toBe(5);
  expect(report.links.first.unregistered.agreed).toMatchObject({
    same: 4,
    different: 0,
    unknown: 0,
    none: 1,
  });
  expect(report.links.first.unnamed.actor).toMatchObject({ same: 5, different: 1, unknown: 0, none: 1 });
  expect(report.links.first.unnamed.shortlist).toMatchObject({ same: 5, different: 1, unknown: 0, none: 1 });
  x.refs = x.refs.filter((r) => r.kind !== 'project' || r.meetingId !== '2');
  const out = await businessMemoryStudy(x, { first: [], back: [] }, byBatch);
  expect(out.links.first.unnamed.stage.unknown).toBe(1);
  expect(out.links.first.all.stage.unknown).toBe(2);
  expect(JSON.stringify(report.links)).not.toMatch(/朝花|胶片|档案|2025/);
});
it('freezes the passage shortlist without any labels and requires two eligible assignments to agree', async () => {
  const x = data();
  const run = async () =>
    (await businessMemory(x, byBatch, new Set(x.docs.map((d) => d.id))))(true, false, true).find(
      (r) => r.meeting === '3',
    )!;
  const chosen = await run();
  expect(chosen.passages?.mixed.slice().sort()).toEqual(['0', '1', '2']);
  expect(chosen.project.corroborated).toBe('x');
  x.refs[0].scopeId = 'y';
  expect((await run()).project.corroborated).toBeUndefined();
  x.refs = [];
  x.catalog = [];
  const unseen = await run();
  expect(unseen.passages).toEqual(chosen.passages);
  expect(unseen.project.corroborated).toBeUndefined();
});
it('does not use Stage material arriving after the first analysis and keeps the raw meeting available', async () => {
  const x = data();
  x.finished = new Map();
  const r = (await businessMemory(x, byBatch, new Set(x.docs.map((d) => d.id))))(true, false, true).find(
    (r) => r.meeting === '3',
  )!;
  expect(r.passages?.mixed.length).toBeGreaterThan(0);
  expect(r.passages?.work).toEqual([]);
  expect(r.client.corroborated).toBeUndefined();
});
it('reconciles recovered and displaced projects under a fixed budget, including the held-out pass', async () => {
  const x = data();
  const report = await businessMemoryStudy(
    x,
    { first: [], back: [] },
    byBatch,
    new Set(x.docs.map((d) => d.id)),
  );
  for (const phase of [
    report.links.first,
    report.links.back,
    report.links.heldBack,
    report.links.heldFirst,
  ]) {
    const r = phase.unnamed;
    expect(r.mixed.same).toBe(r.bodyShortlist.same + r.delta.recovered - r.delta.displaced);
    expect(r.mixed.same + r.mixed.different + r.mixed.unknown + r.mixed.none).toBe(r.total);
  }
  expect(report.rawFirst.corroborated.project.hit).toBeGreaterThan(0);
  expect(JSON.stringify(report)).not.toMatch(/朝花|档案|胶片|2025/);
});
function assignments() {
  const x = data();
  for (const d of x.docs) {
    const key = 'mn.decision:' + d.id;
    const quote = d.text.split('\n')[0];
    d.nodes.push({ key, kind: 'mn.decision', quote, text: quote, sourceText: quote, originalAction: true });
    x.anchors.push({ meeting: d.id, workspace: x.workspace, key, turns: [1], at: x.finished.get(d.id) });
  }
  return x;
}
it('can contrast earlier projects only with clock-valid actions, without any target label', async () => {
  const x = assignments();
  x.refs = x.refs.filter((r) => r.meetingId !== '6');
  const read = async () =>
    (await businessMemory(x, byBatch, new Set(x.docs.map((d) => d.id))))(true, false, true).find(
      (r) => r.meeting === '6',
    )!.project.hearing;
  const before = await read();
  expect(before?.contrast.sort()).toEqual(['x', 'y']);
  expect(before?.ready).toBe(true);
  x.anchors[5].at = x.docs[6].when;
  expect((await read())?.ready).toBe(false);
  x.anchors[5].at = x.finished.get('5');
  x.deny = new Set(['6:y']);
  expect((await read())?.ready).toBe(false);
});
it('reports the equal-budget six-meeting trial without leaking actions or labels', async () => {
  const x = assignments();
  const r = await businessMemoryStudy(x, { first: [], back: [] }, byBatch, new Set(x.docs.map((d) => d.id)));
  expect(r.links.first.unnamed.semanticSix.same).toBe(5);
  expect(r.links.first.unnamed.unionSix.same).toBe(5);
  expect(r.links.first.unnamed.hearing.ready).toBe(1);
  expect(r.links.first.unnamed.hearing.supported).toBe(1);
  expect(JSON.stringify(r)).not.toMatch(/朝花|mn.decision|胶片|档案/);
});

it('only connects independent sources both visible to the target, and grades entire chains', () => {
  const row = (meeting: string, bodyShortlist: string[] = [], bodyPool = bodyShortlist) => ({
    meeting,
    bodyShortlist,
    bodyPool,
  });
  const rows = [
    row('a'),
    row('b', ['a']),
    row('c', ['a', 'b']),
    row('d', ['c', 'a']),
    row('e', ['d', 'b']),
    row('f', ['b', 'c']),
    row('g', ['c', 'e']),
    row('h', ['a', 'b']),
  ];
  const days = new Map(rows.map((r, i) => [r.meeting, '' + i]));
  const labels = new Map([
    ['a', 'x'],
    ['b', 'x'],
    ['c', 'x'],
    ['d', 'x'],
    ['e', 'x'],
    ['f', 'y'],
    ['g', 'y'],
  ]);
  const out = traceDossiers(rows, days);
  const scores = out(rows, (id) => labels.get(id));
  expect(scores).toMatchObject({ total: 8, supported: 4, consistent: 2, conflict: 1, unknown: 1 });
  expect(out([rows[4]], (id) => labels.get(id)).supported).toBe(0);
  expect(out(rows.slice().reverse(), (id) => labels.get(id))).toEqual(scores);
});
it('does not pick among competing histories or take same-day copies as two witnesses', () => {
  const rows = ['a', 'b', 'c', 'd'].map((meeting, i) => ({
    meeting,
    bodyShortlist: [[], ['a'], ['a'], ['a', 'b', 'c']][i],
    bodyPool: ['a', 'b', 'c'].slice(0, i),
  }));
  const days = new Map([
    ['a', '1'],
    ['b', '2'],
    ['c', '2'],
    ['d', '3'],
  ]);
  const result = traceDossiers(rows, days)([rows[3]], () => 'p');
  expect(result).toMatchObject({ supported: 0, competing: 1, twoDays: 1 });
  days.set('a', '2');
  expect(traceDossiers(rows, days)([rows[3]], () => 'p')).toMatchObject({
    supported: 0,
    competing: 0,
    twoDays: 0,
  });
});

async function accessTrial(x: LanguageInput, target = '3') {
  const other = x.docs.filter((d) => d.id !== target).map((d) => ({ meeting: d.id, scope: 'z' }));
  const r = await businessMemoryStudy(
    x,
    { first: other, back: other },
    byBatch,
    new Set(x.docs.map((d) => d.id)),
  );
  return r.access;
}
it('keeps the original three sources when their project is registered later even if they fall out of the top three', async () => {
  const x = data();
  x.catalog[0].createdAt = '2025-03-08T00:00:00.000000Z';
  for (const r of x.refs)
    if (r.scopeId === 'x') r.boundAt = '2025-03-09T' + '0' + r.meetingId + ':00:00.000000Z';
  const report = await accessTrial(x, '1');
  expect(report.unnamedFirstBlank).toMatchObject({
    total: 1,
    notRegistered: 1,
    first: { same: 1, possible: 0, hit: 0 },
    delayed: { possible: 1, hit: 1 },
    gainedWaiting: 1,
  });
  const predict = await businessMemory(x, byBatch, new Set(x.docs.map((d) => d.id)));
  expect(predict(false, true, true).find((r) => r.meeting === '1')!.links.shortlist).not.toContain('0');
  expect(JSON.stringify(report)).not.toMatch(/朝花|2025|档案|胶片/);
});
it('isolates perfect reordering from binding time and records disagreement for an incorrect nearest project', async () => {
  const x = data();
  x.refs[4].scopeId = 'y';
  const report = await accessTrial(x);
  expect(report.firstBlank).toMatchObject({
    total: 1,
    first: { possible: 1, hit: 0, conflict: 1 },
    gainedWaiting: 0,
  });
});
it('measures recovery from a new search separately from waiting for the same source', async () => {
  const x = data();
  const report = await accessTrial(x, '0');
  expect(report.firstBlank).toMatchObject({
    total: 1,
    first: { possible: 0 },
    delayed: { possible: 0 },
    back: { possible: 1 },
    gainedSearch: 1,
  });
});
it('does not manufacture agreement from absent or multiple project references', async () => {
  const x = data();
  x.refs = x.refs.filter((r) => r.meetingId !== '3' || r.kind !== 'project');
  const report = await accessTrial(x);
  expect(report.firstBlank).toMatchObject({ total: 1, noReference: 1, first: { possible: 0, unknown: 1 } });
  expect(report.unnamedFirstBlank.total).toBe(0);
  x.refs.push(
    ...['x', 'y'].map((scopeId) => ({ ...x.refs[0], meetingId: '3', scopeId, boundAt: x.docs[3].when })),
  );
  expect((await accessTrial(x)).firstBlank).toMatchObject({
    multiple: 1,
    first: { possible: 0, unknown: 1 },
  });
});
it('keeps feedback held out and vetoed projects unavailable when projecting later assignments', async () => {
  const x = data();
  for (const r of x.refs) if (r.scopeId === 'x' && r.meetingId !== '3') r.boundAt = x.refs[6].boundAt;
  const report = await accessTrial(x);
  expect(report.firstBlank).toMatchObject({
    first: { possible: 0 },
    delayed: { possible: 0 },
    back: { possible: 0 },
  });
  x.deny = new Set(['3:x']);
  expect((await accessTrial(x)).backBlank.noReference).toBe(1);
});

it('keeps a correct but lower ranked source in the pool and reports displacement after refresh', async () => {
  const x = data();
  for (const r of x.refs) if (r.kind === 'project' && !['0', '1'].includes(r.meetingId)) r.scopeId = 'y';
  const a = await accessTrial(x, '1');
  expect(a.firstBlank).toMatchObject({
    first: { possible: 1 },
    delayed: { possible: 1 },
    back: { possible: 0, pool: 1 },
    lostSearch: 1,
  });
  expect(a.firstBlank.total).toBe(1);
});
it('treats the first and back baselines as independent and counts no trigger as an abstention', async () => {
  const x = data();
  const r = await businessMemoryStudy(
    x,
    { first: [], back: [{ meeting: '1', scope: 'z' }] },
    byBatch,
    new Set(),
  );
  expect(r.access.firstBlank).toMatchObject({ total: 7, first: { abstain: 7 }, delayed: { abstain: 7 } });
  expect(r.access.backBlank.total).toBe(6);
  expect(r.access.backBlank.back.possible).toBeGreaterThan(0);
});
