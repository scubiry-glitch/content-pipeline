import { expect, it } from 'vitest';
import { emergingNames, repeatedNames } from '../../../src/modules/meeting-notes/scope/emergingNames.js';
import { emergingStudy } from '../../../scripts/knowledge/meeting-emerging-names.js';
import type { Sample } from '../../../src/modules/meeting-notes/scope/stageParticipation.js';
const name = '青鸟剧场',
  workspace = 'w';
const docs = [
  '请青鸟剧场准备演出。与青鸟剧场复核预算。',
  '向青鸟剧场交付样品。由青鸟剧场负责签收。',
  '新一轮合作，青鸟剧场完成验收。',
].map((text, i) => ({
  workspace,
  id: String(i + 1),
  when: String(i + 1),
  day: '2025-01-0' + (i + 1),
  text,
}));
const fact = {
  workspaceId: workspace,
  meetingId: '1',
  entity: 'e',
  id: 'f',
  name,
  entityType: 'organization' as const,
  createdAt: '1a',
  turns: [1],
  quote: '请青鸟剧场准备演出',
  side: 'subject' as const,
};
const action = {
  workspace,
  meeting: '2',
  key: 'mn.commitment:2',
  kind: 'commitment' as const,
  at: '2a',
  quote: '向青鸟剧场交付样品',
  turns: [1],
};
const sample: Sample = {
  workspace,
  docs,
  runs: new Map(docs.map((d) => [d.id, d.when + 'b'])),
  receipts: new Set(),
  reservations: [],
  catalog: [],
  deny: new Set(),
  facts: [fact],
  statements: [action],
};
function get(change: Partial<Sample> = {}, id = '2', first = true) {
  return emergingNames({ ...sample, ...change })[first ? 'first' : 'back'].find((x) => x.meeting === id);
}
it('extracts whole repeated names with different boundaries, never an arbitrary substring or an identifier suffix', () => {
  const words = repeatedNames('请青鸟剧场收货。向青鸟剧场交付。给Aurora99签收。由Aurora99协调。');
  expect(words.get(name)).toBe(2);
  expect(words.has('青鸟')).toBe(false);
  expect(words.get('aurora99')).toBe(2);
  expect(words.has('urora99')).toBe(false);
  expect(repeatedNames('青鸟剧场开会。<!-- 青鸟剧场走访 -->').has(name)).toBe(false);
  expect(repeatedNames('请青鸟剧场收货。请青鸟剧场收货。').has(name)).toBe(false);
});
it('discovers a recurring expression even where neither meeting has generated Stage identifiers', () => {
  const r = get({ facts: [], statements: [] })!;
  expect(r.raw[0]).toBe(name);
  expect(r.shared[0]).toBe(name);
  expect(r.typed).toEqual([]);
  expect(r.proven).toEqual([]);
});
it('combines a prior Stage identity with an independent original action and retains both sources', () => {
  const r = get()!;
  expect(r.typed[0]).toMatchObject({ name, kind: 'client' });
  expect(r.proven).toMatchObject([{ name, kind: 'client', fact: 'f', action: action.key, source: '1' }]);
  expect(get({}, '3')!.proven).toEqual([]);
});
it('rejects unverifiable, future, wrong-tenant and missing identities and invalidated actions', () => {
  for (const patch of [
    { turns: [2] },
    { createdAt: '4' },
    { workspaceId: 'x' },
    { entity: '' },
    { name: '青鸟基地' },
    { quote: '没有这句发言' },
  ]) {
    expect(get({ facts: [{ ...fact, ...patch }] })!.typed).toEqual([]);
  }
  for (const patch of [
    { turns: [3] },
    { workspace: 'x' },
    { at: '2c' },
    { quote: '不存在的原话' },
    { kind: 'claim' as const },
  ]) {
    expect(get({ statements: [{ ...action, ...patch }] })!.proven).toEqual([]);
  }
});
it('drops duplicate versions and same day, future, or hidden independent sources', () => {
  for (const patch of [
    { family: '2' },
    { text: docs[1].text },
    { day: docs[1].day },
    { when: '5' },
    { workspace: 'other' },
  ]) {
    const r = get({ docs: [{ ...docs[0], ...patch }, docs[1]] })!;
    expect(r.shared).toEqual([]);
    expect(r.proven).toEqual([]);
  }
});
it('only uses first-run facts at the cutoff and never uses an ingestion receipt to reveal later output', () => {
  const late = { ...fact, createdAt: '4' };
  expect(get({ facts: [late] })!.proven).toEqual([]);
  expect(get({ facts: [late] }, '2', false)!.proven).toHaveLength(1);
  expect(get({ runs: new Map() })).toBeUndefined();
  const r = get({ runs: new Map(), receipts: new Set(['2']) })!;
  expect(r.raw).toContain(name);
  expect(r.proven).toEqual([]);
});
it('protects homonyms, ambiguous types and independent identical quotations', () => {
  for (const patch of [{ entity: 'e2' }, { entityType: 'project' as const }])
    expect(get({ facts: [fact, { ...fact, id: 'f2', ...patch }] })!.typed).toEqual([]);
  const twin = { ...docs[1], text: fact.quote + '。后续讨论不同' };
  expect(get({ docs: [docs[0], twin], statements: [{ ...action, quote: fact.quote }] })!.proven).toEqual([]);
});
it('does not read labels or future catalog names to decide on evidence', () => {
  const locked = { ...sample };
  Object.defineProperty(locked, 'catalog', {
    get: () => {
      throw Error('directory visible');
    },
  });
  Object.defineProperty(locked, 'refs', {
    get: () => {
      throw Error('labels visible');
    },
  });
  expect(emergingNames(locked).first).toEqual(emergingNames(sample).first);
});
it('combines ranked lists with no duplicate vote and retains the verified type', () => {
  const row = get()!;
  expect(row.combined).toEqual([{ name, kind: 'client' }]);
  expect(row.shared).toContain(name);
  expect(get({ facts: [] })!.combined).toEqual([name]);
});
const scope = { workspace, id: 'a', name, kind: 'client' as const, status: 'active', createdAt: '4' };
const refs = [{ meetingId: '2', kind: 'client', scopeId: 'a' }],
  base = { first: [], back: [] };
it('counts later recognition separately from eligible known bindings and keeps diagnostics anonymous', async () => {
  const report = await emergingStudy({ ...sample, catalog: [scope], refs }, base);
  expect(report.first.gaps).toMatchObject({ empty: 3, unavailable: 1, emptyCatalog: 3, mentioned: 1 });
  expect(report.first.proven).toMatchObject({ proposed: 1, recognizedLater: 1, hit: 1 });
  expect(report.first.blank.combined.hit).toBe(1);
  expect(report.first.blank.union.hit).toBe(1);
  expect(report.first.gain.covered).toBe(0);
  expect(report.back.gain).toMatchObject({ covered: 1, client: { hit: 1 } });
  expect(JSON.stringify(report)).not.toContain(name);
});
it('keeps manual exclusions, conflicts and unverified results separate from matches', async () => {
  const early = { ...scope, createdAt: '0' };
  for (const p of [
    { deny: new Set(['2:a']) },
    { catalog: [{ ...early, entityId: 'not-the-stage-entity' }] },
    { reservations: [{ name, owner: null }] },
    { catalog: [early, { ...early, id: 'z' }] },
  ]) {
    const r = await emergingStudy({ ...sample, catalog: [early], refs, ...p }, base);
    expect(r.first.gain.covered).toBe(0);
  }
  const other = { ...early, id: 'z', name: '另一机构' };
  const r = await emergingStudy(
    { ...sample, catalog: [early, other], refs: [{ ...refs[0], scopeId: 'z' }] },
    base,
  );
  expect(r.first.gain.client.conflict).toBe(1);
  expect(
    (await emergingStudy({ ...sample, catalog: [early], refs: [] }, base)).first.gain.client.unknown,
  ).toBe(1);
});
