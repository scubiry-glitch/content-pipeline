import { expect, it } from 'vitest';
import { feedbackFreeReport } from '../../../scripts/knowledge/meeting-feedback-free.js';
import { matchedHit } from '../../../scripts/knowledge/meeting-transfer-control.js';

it('keeps the exact number of examples per project, including zero scores and competing ties', () => {
  // Draw one example of each project. Two of the six draws favour a, one ties.
  const rows = [
    { project: 'a', score: 5 },
    { project: 'b', score: 4 },
    { project: 'a', score: 3 },
    { project: 'b', score: 3 },
    { project: 'a', score: 0 },
  ];
  const keep = new Map([
    ['a', 1],
    ['b', 1],
  ]);
  expect(matchedHit(rows, keep, 'a')).toBeCloseTo(2 / 6);
  expect(matchedHit(rows, keep, 'b')).toBeCloseTo(3 / 6);
  expect(matchedHit(rows, new Map([['a', 2]]), 'a')).toBeCloseTo(1);
  expect(matchedHit(rows, new Map(), 'b')).toBe(0);
});

const at = (d: number) => '2026-01-' + String(d).padStart(2, '0') + 'T00:00:00.000000Z';
function input() {
  const workspace = 'w';
  const word = '乐团完成舞台灯光联调';
  const docs = ['far', 'competitor', 'near', 'copy', 'target'].map((id, i) => ({
    id,
    workspace,
    when: at(i + 2),
    family: id === 'copy' ? 'near' : id,
  }));
  const catalog = ['a', 'b'].map((id) => ({
    workspace,
    id,
    name: id + '方案',
    status: 'active',
    kind: 'project' as const,
    createdAt: at(1),
  }));
  const base = docs.slice(0, -1).map((d) => ({ meeting: d.id, scope: 'a' }));
  const refs = docs.map((d) => ({
    meetingId: d.id,
    confirmed: false,
    kind: 'project',
    scopeId: d.id === 'competitor' ? 'b' : 'a',
    boundAt: at(
      d.id === 'far' ? 2 : d.id === 'competitor' ? 3 : d.id === 'near' ? 8 : d.id === 'target' ? 8 : 5,
    ),
  }));
  const evidence = {
    texts: new Map(
      docs.map((d) => [
        d.id,
        { text: d.id === 'far' ? '议定剧场票价。' : d.id === 'competitor' ? '完成舞台灯光。' : word + '。' },
      ]),
    ),
    runs: [{ workspace, meeting: 'target', at: at(7), first: true, last: true, runId: 'r' }],
    facts: [
      {
        workspaceId: workspace,
        meetingId: 'target',
        id: 'f',
        createdAt: at(7),
        runId: 'r',
        subject: '乐团',
        predicate: '完成',
        object: '舞台灯光联调',
        quote: word,
        turns: [1],
      },
    ],
    endpoints: [],
  };
  const replay = (deny: string[] = []) =>
    feedbackFreeReport(
      { workspace, docs, catalog, base: { first: base, back: base } },
      async () => ({ refs, deny: new Set(deny) }),
      evidence,
    );
  return { refs, docs, catalog, evidence, replay };
}

it('isolates feedback timing from source counts without adding a project to official coverage', async () => {
  const { refs, docs, replay } = input();
  const r = await replay();
  expect(r.first.earliest.covered).toBe(3);
  expect(r.back.earliest.covered).toBe(3);
  expect(r.first.gaps?.transfer.speech).toMatchObject({ different: 1, hit: 0 });
  expect(r.back.gaps?.transfer.speech).toMatchObject({ hit: 1, different: 0 });
  expect(r.back.gaps?.transfer.stage.hit).toBe(1);
  expect(r.back.gaps?.transfer.hold.speech).toMatchObject({ total: 1, full: 1, day: 0, matched: 0.5 });
  expect(r.back.gaps?.transfer.stable.hit).toBe(0);
  expect(JSON.stringify(r.back.gaps?.transfer)).not.toMatch(/target|competitor|乐团|舞台|方案/);
  docs.reverse();
  refs.reverse();
  expect((await replay()).back.gaps?.transfer).toEqual(r.back.gaps?.transfer);
  expect((await replay(['near:a'])).back.gaps?.transfer.speech.different).toBe(1);
  expect((await replay(['target:a'])).back.gaps?.transfer.speech.veto).toBe(1);
});

it('requires independent feedback a day apart for agreement and never reads a future source on arrival', async () => {
  const { refs, evidence, replay, catalog } = input();
  evidence.texts.set('far', { text: '乐团完成舞台灯光联调和票价测算。' });
  const r = await replay();
  expect(r.back.gaps?.transfer.stable.hit).toBe(1);
  expect(r.first.gaps?.transfer.stable.hit).toBe(0);
  refs[2].boundAt = at(6);
  expect((await replay()).first.gaps?.transfer.stable.hit).toBe(0);
  refs[2].boundAt = at(5);
  expect((await replay()).first.gaps?.transfer.stable.hit).toBe(1);
  expect((await replay()).first.gaps?.transfer.operator.hit).toBe(0);
  refs[0].confirmed = refs[2].confirmed = true;
  expect((await replay()).first.gaps?.transfer.operator.hit).toBe(1);
  refs[0].boundAt = at(4).replace('.000000', '.000001');
  expect((await replay()).first.gaps?.transfer.stable.hit).toBe(0);
  refs[0].boundAt = at(4);
  expect((await replay()).first.gaps?.transfer.stable.hit).toBe(1);
  evidence.facts[0].runId = 'withdrawn';
  expect((await replay()).back.gaps?.transfer.stable.hit).toBe(0);
  catalog[0].createdAt = at(6);
  expect((await replay()).first.gaps?.transfer.speech.hit).toBe(0);
});
