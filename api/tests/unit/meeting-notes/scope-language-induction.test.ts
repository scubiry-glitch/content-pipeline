import { expect, it } from 'vitest';
import { feedbackFreeReport } from '../../../scripts/knowledge/meeting-feedback-free.js';

function study() {
  const docs = ['a', 'b', 'c', 'd', 'e', 'q'].map((id, i) => ({
    workspace: 'w',
    id,
    family: id,
    when: String(2 + i),
  }));
  const catalog = ['白鹭计划', '青松计划'].map((name, i) => ({
    workspace: 'w',
    id: String(i),
    name,
    kind: 'project' as 'project' | 'client',
    status: 'active',
    createdAt: '1',
  }));
  const texts = new Map(
    docs.map(({ id }, i) => [
      id,
      {
        text: [
          i < 2 ? '白鹭计划' : i < 5 ? '青松计划' : '本次讨论',
          i < 2 || i === 5 ? '青禾剧社核对舞台灯光。' : '雨燕银行核对存款利率。',
          i < 2 || i === 5 ? '剧场座位安排' : '柜台贷款审核',
          '记录编号' + id,
        ].join('\n\n'),
      },
    ]),
  );
  const runs = docs.map(({ id, when }) => ({
    workspace: 'w',
    meeting: id,
    runId: id,
    at: when + '1',
    first: true,
    last: true,
  }));
  const facts = docs.map(({ id, when }, i) => ({
    workspaceId: 'w',
    meetingId: id,
    runId: id,
    id,
    createdAt: when,
    subject: i < 2 || i === 5 ? '青禾剧社' : '雨燕银行',
    predicate: '核对',
    object: i < 2 || i === 5 ? '舞台灯光' : '存款利率',
    quote: texts.get(id)!.text.split('\n\n')[1],
    turns: [2],
  }));
  const refs = [{ kind: 'project', scopeId: '0', meetingId: 'q' }];
  const base = docs.slice(0, -1).map(({ id }) => ({ meeting: id, scope: '0' }));
  const replay = async (deny: string[] = []) =>
    feedbackFreeReport(
      { workspace: 'w', docs, catalog, base: { first: base, back: base } },
      async () => ({ refs, deny: new Set(deny) }),
      { texts, runs, facts, endpoints: [] },
    );
  return { docs, catalog, texts, runs, facts, refs, replay };
}
it('learns the uncommon project from other named meetings before seeing feedback', async () => {
  const { replay, refs } = study();
  const r = await replay();
  expect(r.first.gaps?.induction.project).toMatchObject({
    agree: { hit: 1 },
    unnamed: { hit: 1 },
    popular: { different: 1 },
  });
  expect(r.first.earliest.covered).toBe(5);
  expect((await replay(['q:0'])).first.gaps?.induction.project.agree.veto).toBe(1);
  refs.length = 0;
  expect((await replay()).back.gaps?.induction.project.unnamed.unknown).toBe(1);
  expect(JSON.stringify(r.first.gaps?.induction)).not.toContain('白鹭');
});
it.each(['copy', 'foreign', 'late', 'late scope', 'negative'] as const)(
  'cannot train a first prediction on %s',
  async (why) => {
    const { docs, catalog, texts, runs, replay } = study();
    if (why === 'copy') docs[1].family = 'a';
    if (why === 'foreign') docs[1].workspace = 'elsewhere';
    if (why === 'late') runs[1].at = '7';
    if (why === 'late scope') catalog[0].createdAt = '7';
    if (why === 'negative') texts.get('b')!.text = '不涉及' + texts.get('b')!.text;
    const r = await replay();
    expect(r.first.gaps?.induction.project.agree.hit).toBe(0);
    expect(r.back.gaps?.induction.project.agree.hit).toBe(why.startsWith('late') ? 1 : 0);
  },
);
it('does not reuse the Stage turn, a hidden note or an unstated object as a second view', async () => {
  const { texts, facts, replay } = study();
  texts.get('q')!.text = '本次讨论\n\n青禾剧社核对舞台灯光。\n\n<!-- 剧场座位安排 -->';
  expect((await replay()).first.gaps?.induction.project).toMatchObject({
    stage: { hit: 1 },
    speech: { hit: 0 },
    agree: { hit: 0 },
  });
  facts[5].object = '库存盘点';
  expect((await replay()).first.gaps?.induction.project.stage.hit).toBe(0);
});

it('measures the source label and isolates different words from a repeated Stage phrase', async () => {
  const { texts, replay } = study();
  texts.get('q')!.text = '白鹭计划\n\n青禾剧社核对舞台灯光。\n\n舞台灯光';
  expect((await replay()).first.gaps?.induction.project).toMatchObject({
    spokenName: { hit: 1 },
    agree: { hit: 1 },
    distinct: { hit: 0 },
    unnamed: { hit: 0 },
  });
});
it('compares on the same unnamed targets and abstains on tied popularity', async () => {
  const { texts, replay } = study();
  texts.get('e')!.text = '青松计划及白鹭计划';
  expect((await replay()).first.gaps?.induction.project).toMatchObject({
    distinct: { hit: 1 },
    unnamed: { hit: 1 },
    matched: { hit: 0 },
    popular: { different: 0 },
  });
});

it('keeps the named Scope as a comparison and masks its words in both inputs', async () => {
  const { texts, facts, replay } = study();
  const quote = '青禾剧社核对白鹭计划。';
  texts.get('q')!.text = quote + '\n\n白鹭计划';
  Object.assign(facts[5], { object: '白鹭计划', quote, turns: [1] });
  expect((await replay()).first.gaps?.induction.project).toMatchObject({
    spokenName: { hit: 1 },
    stage: { hit: 0 },
    speech: { hit: 0 },
  });
});
it('requires a unique run and keeps project and party decisions separate', async () => {
  const { runs, replay } = study();
  runs.push({ ...runs[5], runId: 'ambiguous', last: false });
  const r = await replay();
  expect(r.first.gaps?.induction.project.agree.hit).toBe(0);
  expect(r.back.gaps?.induction.project.agree.hit).toBe(1);
  expect(r.back.gaps?.induction.client.agree.unknown).toBe(0);
});
it('separates the absence of teaching examples from a ranking failure after freezing the choices', async () => {
  const { replay, refs, texts, catalog } = study();
  const first = async () => (await replay()).first.gaps?.induction.pool.project;
  expect(await first()).toMatchObject({
    reference: 1,
    available: 1,
    seen: 1,
    repeated: 1,
    speech: 1,
    stage: 1,
    both: 1,
    selected: 1,
  });
  refs[0].scopeId = '1';
  expect(await first()).toMatchObject({ reference: 1, available: 1, repeated: 1, both: 0, selected: 0 });
  refs[0].scopeId = '0';
  texts.get('a')!.text = '空白';
  expect(await first()).toMatchObject({ seen: 1, repeated: 0, both: 0 });
  catalog[0].createdAt = '7';
  expect(await first()).toMatchObject({ reference: 1, available: 0 });
});

function laterStudy() {
  const x = study();
  x.docs[5].when = '10';
  x.runs[5].at = '11';
  x.facts[5].createdAt = '10';
  x.catalog[0].createdAt = '15';
  return x;
}
it('audits a later name separately from the original prediction and keeps vetoes visible', async () => {
  const { replay, refs, catalog } = laterStudy();
  const r = await replay();
  expect(r.first.gaps?.laterNaming.project).toMatchObject({
    createdLater: { reference: 1, named: 1, available: 1, both: 1, raw: 1, work: 1, corroborated: 1 },
    consensus: { hit: 1 },
    repeated: { hit: 1 },
  });
  expect(r.first.gaps?.induction.project.agree.hit).toBe(0);
  expect(r.back.earliest.covered).toBe(5);
  expect((await replay(['q:0'])).back.gaps?.laterNaming.project.consensus.veto).toBe(1);
  // A client name leaves the project target intact and masks just the work.
  const masked = laterStudy();
  masked.catalog.push({ ...catalog[1], id: '2', name: '舞台灯光', kind: 'client' });
  const stats = async () => (await masked.replay()).first.gaps?.laterNaming.project.createdLater;
  expect(await stats()).toMatchObject({ both: 1, raw: 1, work: 0 });
  masked.facts.length = 0;
  expect(await stats()).toMatchObject({ available: 1, both: 0, raw: 0, work: 0 });
  catalog[0].createdAt = '01';
  refs[0].scopeId = '1';
  const other = (await replay()).back.gaps?.laterNaming.project;
  expect(other?.existing).toMatchObject({ reference: 1, available: 1, work: 0 });
  expect(other?.consensus.different).toBe(1);
  refs.length = 0;
  expect((await replay()).back.gaps?.laterNaming.project.consensus.unknown).toBe(1);
});
it.each(['tie', 'not yet listed', 'other family copy', 'same turn', 'competing name'] as const)(
  'rejects unsupported forward corroboration from %s',
  async (why) => {
    const { replay, docs, runs, texts, catalog } = laterStudy();
    if (why === 'tie') runs[5].at = '3';
    if (why === 'not yet listed') catalog[0].createdAt = '3';
    if (why === 'other family copy') docs[0].family = docs[1].family = 'q';
    if (why === 'same turn') texts.get('q')!.text = '本次讨论\n\n青禾剧社核对舞台灯光。\n\n舞台灯光';
    if (why === 'competing name') texts.get('b')!.text = texts.get('b')!.text.replace('白鹭', '青松');
    const p = (await replay()).back.gaps?.laterNaming.project;
    expect(p?.consensus.hit).toBe(0);
    if (why === 'not yet listed') expect(p?.createdLater).toMatchObject({ named: 1, available: 0 });
    if (why === 'competing name') expect(p?.conflicts).toBe(1);
  },
);
