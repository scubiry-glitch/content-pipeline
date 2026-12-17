import { expect, it, vi } from 'vitest';
import { transitionStudy } from '../../../scripts/knowledge/meeting-work-transition.js';
import type { SnapshotInput } from '../../../scripts/knowledge/meeting-snapshot-work.js';

const encode = async (texts: string[]) =>
  texts.map((t) => [[...['水压试验', '渗漏检查', '场地丈量', '地坪浇筑'].map((s) => Number(t.includes(s)))]]);
function sample(): SnapshotInput {
  const workspace = 'w';
  const docs = ['甲', '乙', '丙'].map((id, i) => ({
    workspace,
    id,
    day: '2026-04-0' + (i + 1),
    when: String(i * 2 + 1),
    text:
      id +
      '发言。北区工程' +
      ['安排水压试验。进行渗漏检查。', '安排场地丈量。进行地坪浇筑。', '安排渗漏检查。进行水压试验。'][i],
  }));
  return {
    workspace,
    docs,
    records: docs.map((d, i) => ({
      workspace,
      meeting: d.id,
      run: 'r' + i,
      source: 'stage',
      first: true,
      last: true,
      at: String(2 * i + 2),
      actions: ['北区工程' + ['安排水压试验', '安排场地丈量', '安排渗漏检查'][i]],
      claims: [['进行渗漏检查', '进行地坪浇筑', '进行水压试验'][i]],
    })),
    facts: [],
    catalog: ['p', 'q'].map((id, i) => ({
      workspace,
      id,
      kind: 'project',
      name: i ? '西区工程' : '北区工程',
      status: 'active',
      createdAt: '0',
    })),
    refs: docs.map((d, i) => ({
      meetingId: d.id,
      kind: 'project',
      scopeId: i === 1 ? 'q' : 'p',
      boundAt: String(i * 2 + 2),
    })),
    deny: new Set(),
    base: { first: [], back: [] },
  };
}
it('can find a continuation when the former action occurs in the new facts and vice versa', async () => {
  const e = vi.fn(encode);
  const r = await transitionStudy(sample(), e);
  expect(r.first.cross).toMatchObject({ pairs: { same: 1 }, project: { hit: 1 }, late: 0 });
  expect(r.first.parallel.pairs.same).toBe(0);
  expect(r.first.agree.project.hit).toBe(1);
  expect(r.first.two.project.hit).toBe(0);
  expect(r.back.cross.pairs.same).toBe(2);
  expect(JSON.stringify(e.mock.calls)).not.toContain('北区工程');
  expect(JSON.stringify(r)).not.toMatch(/北区|渗漏|试验|甲|乙|丙/);
});
it.each([
  'workspace',
  'sameDay',
  'future',
  'lateRun',
  'sameFamily',
  'clone',
  'duplicate',
  'ambiguousRecord',
  'wrongRun',
  'hidden',
  'sameClause',
  'ungrounded',
  'oneWay',
] as const)('excludes %s from the first-pass join', async (mode) => {
  const x = sample(),
    a = x.docs[0],
    c = x.docs[2],
    r = x.records[0];
  if (mode === 'workspace') r.workspace = 'other';
  if (mode === 'sameDay') a.day = c.day;
  if (mode === 'future') a.day = '2026-05-01';
  if (mode === 'lateRun') r.at = c.when;
  if (mode === 'sameFamily') a.family = c.family = 'f';
  if (mode === 'clone') a.text = c.text;
  if (mode === 'duplicate') x.records.push({ ...r });
  if (mode === 'ambiguousRecord') r.first = false;
  if (mode === 'wrongRun') r.run = '';
  if (mode === 'hidden') a.text = a.text.replace('进行渗漏检查。', '<!--进行渗漏检查。-->');
  if (mode === 'sameClause') a.text = a.text.replace('试验。', '试验');
  if (mode === 'ungrounded') a.text = '另行组织讨论。';
  if (mode === 'oneWay') {
    a.text = a.text.replace('渗漏检查', '场地丈量');
    r.claims = ['进行场地丈量'];
  }
  const result = await transitionStudy(x, encode);
  expect(result.first.cross.project.hit).toBe(0);
});
it('separates matching a source from having a timely binding', async () => {
  const x = sample();
  x.refs[0].boundAt = x.docs[2].when;
  const r = await transitionStudy(x, encode);
  expect(r.first.cross).toMatchObject({ pairs: { same: 1 }, late: 1, project: { hit: 0 } });
  expect(r.back.cross.project.hit).toBe(2);
});
it.each(['source', 'target', 'lateDirectory', 'blocked', 'multiple'] as const)(
  'rejects a %s veto without switching to another result',
  async (mode) => {
    const x = sample();
    if (mode === 'source') x.deny = new Set(['甲:p']);
    if (mode === 'target') x.deny = new Set(['丙:p']);
    if (mode === 'lateDirectory') x.catalog[0].createdAt = x.docs[2].when;
    if (mode === 'blocked') x.catalog[0].status = 'blocked';
    if (mode === 'multiple') x.refs.push({ ...x.refs[0], scopeId: 'q' });
    const r = await transitionStudy(x, encode);
    expect(r.first.cross.project.hit + r.first.cross.project.conflict + r.first.cross.project.unknown).toBe(
      0,
    );
  },
);
it('abstains on a tie between independent meetings, requires both witnesses for two-source transfer', async () => {
  const x = sample();
  x.docs[1].text = x.docs[0].text.replace('甲', '乙');
  x.records[1] = { ...x.records[0], run: 'ry', meeting: '乙', at: '4' };
  x.refs[1].scopeId = 'p';
  const r = await transitionStudy(x, encode);
  expect(r.first.cross.pairs.same).toBe(0);
  expect(r.first.two.project.hit).toBe(1);
  x.refs[1].scopeId = 'q';
  expect((await transitionStudy(x, encode)).first.two.project.hit).toBe(0);
});
it('keeps base coverage and reports only genuinely additional proposals', async () => {
  const x = sample();
  x.base.first.push({ meeting: '丙', scope: 'p' });
  const r = await transitionStudy(x, encode);
  expect(r.first.cross).toMatchObject({ covered: 1, project: { hit: 0 }, pairs: { same: 1 } });
});

it.each(['timely', 'directory', 'both', 'label', 'covered'] as const)(
  'accounts for a correct link when blocked by %s',
  async (mode) => {
    const x = sample();
    if (mode === 'directory' || mode === 'both') x.catalog[0].createdAt = '5';
    if (mode === 'label' || mode === 'both') x.refs[0].boundAt = '5';
    if (mode === 'covered') x.base.first.push({ meeting: '丙', scope: 'p' });
    const result = await transitionStudy(x, encode);
    const accounting = result.first.availability;
    expect(accounting[mode]).toBe(1);
    expect(Object.values(accounting).reduce((a, b) => a + b, 0)).toBe(result.first.cross.pairs.same);
  },
);
it('tests competing routes on the same withheld target without scoring either source on itself', async () => {
  const x = sample();
  x.docs[1].text = x.docs[2].text.replace('丙', '乙');
  x.records[1] = { ...x.records[2], run: 'r2b', meeting: '乙', at: '4' };
  const before = await transitionStudy(x, encode);
  expect(before.first.change).toMatchObject({ corrected: 1, broken: 0 });
  x.refs[2].scopeId = 'q';
  const after = await transitionStudy(x, encode);
  expect(after.first.change).toMatchObject({ corrected: 0, broken: 1 });
  // Both the second and third meeting now disagree with the first.
  expect(before.first.cross.project.conflict).toBe(1);
  expect(after.first.cross.project.conflict).toBe(2);
});
it('keeps project and organization references separate and ignores parent-only clients', async () => {
  const x = sample();
  x.catalog.push({
    workspace: 'w',
    id: 'o',
    kind: 'client',
    name: '灯塔工厂',
    status: 'active',
    createdAt: '0',
  });
  x.refs.push(
    ...['甲', '丙'].map((meetingId) => ({ meetingId, kind: 'client', scopeId: 'o', boundAt: '2' })),
  );
  expect((await transitionStudy(x, encode)).first.cross.client.hit).toBe(1);
  x.catalog.push({
    workspace: 'w',
    id: 'o1',
    kind: 'client',
    name: '灯塔一厂',
    status: 'active',
    createdAt: '0',
    parentId: 'o',
  });
  expect((await transitionStudy(x, encode)).first.cross.client.hit).toBe(0);
});

it('requires the historical action to predict this meeting better than an alternative, in both directions', async () => {
  const x = sample();
  expect((await transitionStudy(x, encode)).first.specific.project.hit).toBe(1);
  // The second meeting is now a competing follow-up to the first.
  x.docs[1].text = x.docs[2].text.replace('丙', '乙');
  x.records[1] = { ...x.records[2], run: 'r2b', meeting: '乙', at: '4' };
  const r = await transitionStudy(x, encode);
  expect(r.first.cross.project.hit).toBe(1);
  expect(r.first.specific.selected).toBe(0);
});
it('does not calibrate specificity against future meetings, same-day alternatives or copies', async () => {
  for (const k of ['future', 'sameDay', 'copy']) {
    const x = sample();
    if (k === 'future') x.records[1].at = '9';
    if (k === 'sameDay') x.docs[1].day = x.docs[0].day;
    if (k === 'copy') x.docs[1].family = x.docs[0].family = 'f';
    const r = await transitionStudy(x, encode);
    expect(r.first.specific.selected).toBe(0);
  }
});
it('can connect an archived original action and a grounded current Stage fact across schema generations', async () => {
  const x = sample();
  x.records[0].source = 'legacy';
  x.records[2].claims = [];
  const f = {
    workspaceId: 'w',
    meetingId: '丙',
    id: 'f',
    subject: '甲方',
    predicate: '核对',
    object: '水压试验',
    quote: '进行水压试验',
    turns: [1],
    createdAt: '6',
    runId: 'r2',
  };
  x.facts = [f];
  expect((await transitionStudy(x, encode)).first.cross.project.hit).toBe(1);
  for (const patch of [
    { workspaceId: 'other' },
    { meetingId: '甲' },
    { runId: 'another' },
    { turns: [9] },
    { createdAt: '7' },
  ]) {
    x.facts = [{ ...f, ...patch }];
    expect((await transitionStudy(x, encode)).first.cross.project.hit).toBe(0);
  }
});
it('does not let input order or the presence of reference labels change the retrieval result', async () => {
  const x = sample();
  const r = await transitionStudy(x, encode);
  x.docs.reverse();
  x.records.reverse();
  x.refs.reverse();
  expect(await transitionStudy(x, encode)).toEqual(r);
  x.refs = [];
  const blind = await transitionStudy(x, encode);
  expect(blind.first.cross.selected).toBe(r.first.cross.selected);
  expect(blind.first.cross.pairs.missing).toBe(1);
  expect(blind.first.cross.covered).toBe(0);
});
it('refuses incomplete vectors and avoids encoding any out-of-workspace evidence', async () => {
  const x = sample();
  await expect(transitionStudy(x, async () => [])).rejects.toThrow('incomplete embeddings');
  const e = vi.fn(encode);
  const r = await transitionStudy({ ...x, workspace: 'empty' }, e);
  expect(r.total).toBe(0);
  expect(e).not.toHaveBeenCalled();
});
