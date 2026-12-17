import { it, expect } from 'vitest';
import {
  predictionStudy,
  selectEvidence,
  type Reading,
} from '../../../scripts/knowledge/meeting-memory-prediction.js';
import type { LanguageInput } from '../../../src/modules/meeting-notes/scope/projectLanguage.js';

const date = (d: number) => '2025-06-0' + d + 'T08:00:00.000000Z';
function fixture(): LanguageInput {
  const workspace = 'here';
  const docs = [
    '雨灯返厂前先核对密封批号。',
    '晚宴还要确认出席人数。',
    '分配售票收入。',
    '车间密封复检完成，送回展厅。',
    '后续换灯。',
  ].map((text, i) => ({
    id: 'private' + i,
    when: date(i + 1),
    day: date(i + 1).slice(0, 10),
    workspace,
    text: text + '<!--隐文-->',
    nodes: [],
  }));
  const runs = docs.map((d) => ({
    workspace,
    meeting: d.id,
    runId: d.id,
    first: true,
    last: true,
    at: d.when,
  }));
  return {
    workspace,
    docs,
    runs,
    subjects: [],
    anchors: [],
    finished: new Map(runs.map((r) => [r.meeting, r.at])),
    deny: new Set(),
    catalog: ['隐藏甲', '隐藏乙'].map((name, i) => ({
      id: 'p' + i,
      workspace,
      name,
      status: 'active',
      kind: 'project',
      createdAt: date(i ? 1 : 6),
    })),
    refs: docs.map((d, i) => ({
      kind: 'project',
      meetingId: d.id,
      scopeId: i === 1 || i === 2 ? 'p1' : 'p0',
      boundAt: i === 1 || i === 2 ? d.when : date(i === 0 ? 7 : 8),
    })),
  };
}
const encode = async (values: string[]) =>
  values.map((v) => [
    [
      1,
      v.startsWith('雨灯')
        ? 0.5
        : v.startsWith('晚宴')
          ? 0.1
          : v.startsWith('分配')
            ? 0.7
            : v.startsWith('后续')
              ? 0.8
              : 0,
    ],
  ]);
const tag = (r: Reading) =>
  JSON.stringify(r.sources.map((lines) => (lines.join('').includes('雨灯') ? [2, 3] : [0, -1])));
async function run(x = fixture(), judge = tag) {
  const requests: Reading[] = [];
  const out = await predictionStudy(
    x,
    { first: [], back: [] },
    encode,
    new Set(x.docs.map((d) => d.id)),
    async (batch) => {
      requests.push(...batch);
      return batch.map(judge);
    },
  );
  return { out, requests };
}
it('chooses a positive gain and requires independent support from both token ranges for the strict choice', () => {
  expect(selectEvidence('[[1,2],[0,-2]]', 2)).toEqual({ best: 0, stable: 0 });
  expect(selectEvidence('[[1,3],[2,0]]', 2)).toEqual({ best: 0, stable: undefined });
  expect(selectEvidence('[[-1,0],[-3,-5]]', 2).best).toBeUndefined();
  expect(selectEvidence('[[1,2],[2,1]]', 2).best).toBeUndefined();
  expect(selectEvidence('[[0,0]]', 1).stable).toBeUndefined();
});
it.each(['null', '[[3,2]]', '[[0,1],[1e999,1]]', '[[null,1],[1,1]]', '[[1],[1]]', 'text'])(
  'rejects invalid scores %s',
  (s) => {
    expect(() => selectEvidence(s, 2)).toThrow();
  },
);
it('separates pre-catalog recognition from a later scope and never discloses private evidence', async () => {
  const { out, requests } = await run();
  const first = requests.find((r) => r.current[0].startsWith('车间'))!;
  expect(JSON.stringify(first)).not.toMatch(/后续|隐文|private|隐藏/);
  expect(JSON.stringify(first)).toContain('雨灯');
  expect(out.first.beforeCatalog.stable.hit).toBeGreaterThan(0);
  expect(out.first.beforeCatalog.transfer.hit).toBe(0);
  expect(out.delayed.beforeCatalog.transfer.hit).toBeGreaterThan(0);
  expect(out.first.beforeCatalog.nearest.conflict).toBeGreaterThan(0);
  expect(JSON.stringify(out)).not.toMatch(/车间|隐藏|private|雨灯/);
});
it('freezes exactly the same reads with an empty catalog and no labels', async () => {
  const x = fixture();
  x.catalog = [];
  x.refs = [];
  const { out, requests } = await run(x);
  expect(requests).toEqual((await run()).requests);
  expect(out.first.all.stable.unknown).toBeGreaterThan(0);
  expect(out.first.all.transfer.hit).toBe(0);
});
it.each(['same', 'denied', 'foreign', 'conflicting', 'removed', 'batch'])(
  'cannot project a source when %s',
  async (mode) => {
    const x = fixture();
    if (mode === 'same') x.docs[0].family = x.docs[3].id;
    if (mode === 'denied') x.deny = new Set([x.docs[0].id + ':p0']);
    if (mode === 'foreign') x.docs[0].workspace = 'else';
    if (mode === 'conflicting') x.refs.push({ ...x.refs[0], scopeId: 'p1' });
    if (mode === 'removed') x.refs.shift();
    if (mode === 'batch') x.refs[0].boundAt = date(8);
    const { out } = await run(x);
    expect(out.delayed.beforeCatalog.transfer.hit).toBe(0);
  },
);
it('will not substitute facts after their run or cross the first snapshot', async () => {
  const x = fixture(),
    d = x.docs[0];
  x.runs[0].at = date(5);
  x.finished = new Map([...x.finished, [d.id, date(5)]]);
  x.subjects = [
    {
      workspaceId: x.workspace,
      entity: 'e',
      entityType: 'company',
      id: 'f',
      meetingId: d.id,
      subject: '雨灯返厂',
      object: '批号',
      predicate: '核对',
      quote: '雨灯返厂前先核对密封批号',
      runId: d.id,
      createdAt: date(5),
      turns: [1],
    },
  ];
  const { requests } = await run(x);
  const q = requests.filter((r) => r.current[0].startsWith('车间'));
  expect(q[0].sources.flat()).toContain('雨灯返厂前先核对密封批号。');
  expect(q[1].sources.flat()).toContain('雨灯返厂前先核对密封批号');
});
it('rejects interrupted batches', async () => {
  const x = fixture();
  await expect(
    predictionStudy(x, { first: [], back: [] }, encode, new Set(x.docs.map((d) => d.id)), async () => []),
  ).rejects.toThrow(/incomplete/);
});

it('uses later fulfilment only to check frozen sources, never to select a source or assign a project', async () => {
  const x = fixture();
  const data = {
    nodes: [{ workspace: x.workspace, meeting: x.docs[0].id, key: 'mn.commitment:c', at: date(1) }],
    edges: [
      {
        id: 'e',
        workspace: x.workspace,
        meeting: x.docs[3].id,
        from: 'mn.meeting:' + x.docs[3].id,
        to: 'mn.commitment:c',
        rel: 'completes',
        at: date(6),
        quote: '车间密封复检完成',
        turns: [1],
      },
    ],
  };
  const check = async () => {
    const reads: Reading[] = [];
    const result = await predictionStudy(
      x,
      { first: [], back: [] },
      encode,
      new Set(x.docs.map((d) => d.id)),
      async (qs) => {
        reads.push(...qs);
        return qs.map(tag);
      },
      data,
    );
    expect(reads).toEqual((await run(x)).requests);
    return result;
  };
  const r = await check();
  expect(r.first.beforeCatalog.followUp.available).toBe(0);
  expect(r.delayed.beforeCatalog.followUp).toMatchObject({
    available: 1,
    top: 1,
    stable: 1,
    nearest: 0,
    same: 1,
  });
  data.edges[0].quote = '无关';
  expect((await check()).back.all.followUp.available).toBe(0);
  data.edges[0].quote = '车间密封复检完成';
  data.nodes[0].workspace = 'else';
  expect((await check()).delayed.all.followUp.available).toBe(0);
});
it('keeps first and back coverage distinct under delayed recognition', async () => {
  const x = fixture();
  const out = await predictionStudy(
    x,
    { first: [], back: [{ meeting: 'private3', scope: 'p0' }] },
    encode,
    new Set(x.docs.map((d) => d.id)),
    async (batch) => batch.map(tag),
  );
  expect(out.first.blank.total).toBe(5);
  expect(out.back.blank.total).toBe(4);
  expect(out.delayed.remaining.total).toBe(out.first.beforeCatalog.total - 1);
  expect(out.delayed.beforeCatalog.total).toBe(out.first.beforeCatalog.total);
});
