import { expect, it } from 'vitest';
import type { LanguageInput } from '../../../src/modules/meeting-notes/scope/projectLanguage.js';
import { budgetTrial, type CardRequest } from '../../../scripts/knowledge/meeting-memory-budget.js';

const stamp = (n: number) => '2025-05-' + String(n).padStart(2, '0') + 'T00:00:00.000000Z';
function source(): LanguageInput {
  const workspace = 'inside';
  const docs = ['极近但偶然', '完全另一种业务', '定制旧设备', '验收旧设备', '最近会议', '本次返工'].map(
    (s, i) => ({
      workspace,
      id: 'id' + i,
      when: stamp(i + 1),
      day: stamp(i + 1).slice(0, 10),
      nodes: [],
      text: s + '在风车工坊进行。<!-- 私有标签 -->',
    }),
  );
  const runs = docs.map((d) => ({
    workspace,
    meeting: d.id,
    at: d.when,
    first: true,
    last: true,
    runId: d.id,
  }));
  return {
    workspace,
    docs,
    runs,
    subjects: [],
    anchors: [],
    deny: new Set(),
    finished: new Map(runs.map((r) => [r.meeting, r.at])),
    catalog: ['甲秘密', '乙秘密', '丙秘密'].map((name, i) => ({
      workspace,
      id: 'key' + i,
      kind: 'project',
      status: 'active',
      name,
      createdAt: stamp(1),
    })),
    refs: docs.map((d, i) => ({
      meetingId: d.id,
      kind: 'project',
      boundAt: d.when,
      scopeId: 'key' + [0, 0, 1, 1, 2, 1][i],
    })),
  };
}
const encode = async (texts: string[]) =>
  texts.map((t) => [
    [
      1,
      t.startsWith('完全')
        ? 4
        : t.startsWith('最近')
          ? 2
          : t.startsWith('定制')
            ? 0.3
            : t.startsWith('验收')
              ? 0.4
              : t.startsWith('本次')
                ? 0
                : 0.05,
    ],
  ]);
async function run(
  x = source(),
  choose = (q: CardRequest) =>
    Object.keys(q.候选).find((k) => q.候选[k].some((line) => line.includes('旧设备'))) || '0',
) {
  const requests: CardRequest[] = [];
  const out = await budgetTrial(
    x,
    { first: [], back: [] },
    encode,
    new Set(x.docs.map((d) => d.id)),
    async (batch) => {
      requests.push(...batch);
      return batch.map(choose);
    },
    new Set(['id5']),
  );
  return { out, requests };
}
it('compares project histories with recent meetings and nearest sources without using target labels', async () => {
  const { out, requests } = await run();
  expect(out.first.covered).toBe(0);
  expect(out.first.all.total).toBe(6);
  const r = out.first.read;
  expect(r.total).toBe(1);
  expect(r.recent.rank.conflict).toBe(1);
  expect(r.nearest.rank.conflict).toBe(1);
  expect(r.profile.rank.hit).toBe(1);
  expect(r.memory.rank.hit).toBe(1);
  expect(r.memory.read.hit).toBe(1);
  expect(requests).toHaveLength(8);
  expect(JSON.stringify(requests)).not.toMatch(/私有|秘密|id\d|key\d/);
  expect(JSON.stringify(out)).not.toMatch(/工坊|业务|设备|id\d|key\d/);
  for (const q of requests) {
    expect(Object.keys(q.候选)).toHaveLength(3);
    for (const lines of Object.values(q.候选)) {
      expect(lines.length).toBeLessThanOrEqual(3);
      expect(lines.every((s) => Array.from(s).length <= 90)).toBe(true);
    }
  }
});
it('isolates first availability from later registration', async () => {
  const x = source();
  x.refs[2].boundAt = x.refs[3].boundAt = stamp(8);
  x.catalog[1].createdAt = stamp(7);
  const { out, requests } = await run(x);
  expect(out.first.read.memory.read.abstain).toBe(1);
  expect(JSON.stringify(requests.slice(0, 4))).not.toContain('旧设备');
  expect(out.back.read.memory.read.hit).toBe(1);
});
it.each(['copy', 'veto', 'foreign', 'feedback', 'revoked'])(
  'never reads an ineligible source (%s)',
  async (mode) => {
    const x = source();
    for (const i of [2, 3]) {
      if (mode === 'foreign') x.docs[i].workspace = 'other';
      if (mode === 'copy') x.docs[i].family = 'id5';
      if (mode === 'feedback') x.refs[i].boundAt = x.refs[5].boundAt;
      if (mode === 'revoked') x.catalog[1].status = 'archived';
      if (mode === 'veto') x.deny = new Set(['id5:key1']);
    }
    const { out, requests } = await run(x);
    expect(out.back.read.memory.read.hit).toBe(0);
    expect(JSON.stringify(requests)).not.toContain('旧设备');
  },
);
it('never treats a target with multiple references as a verified hit', async () => {
  const x = source();
  x.refs.push({ ...x.refs[5], scopeId: 'key2' });
  expect((await run(x)).out.back.read.memory.read.unknown).toBe(1);
});
it('does not turn malformed responses into a prediction', async () => {
  const { out } = await run(source(), () => 'B12');
  expect(out.first.read.memory.read).toMatchObject({ abstain: 1, hit: 0, invalid: 1 });
});
it('rejects an interrupted judge', async () => {
  const x = source();
  await expect(
    budgetTrial(x, { first: [], back: [] }, encode, new Set(x.docs.map((d) => d.id)), async () => []),
  ).rejects.toThrow(/incomplete/);
});

it('only incorporates a prior subject quote once its Stage version is available', async () => {
  const x = source(),
    d = x.docs[2];
  const late = stamp(7);
  x.runs[2].at = late;
  x.finished = new Map([...x.finished, [d.id, late]]);
  x.subjects = [
    {
      id: 's',
      workspaceId: x.workspace,
      meetingId: d.id,
      runId: x.runs[2].runId!,
      createdAt: late,
      entityType: 'company',
      entity: 'e',
      subject: '风车工坊',
      predicate: '进行',
      object: '定制',
      turns: [1],
      quote: '风车工坊进行',
    },
  ];
  const checked = await run(x);
  expect(checked.out.first.read.withFacts).toBe(0);
  expect(checked.out.back.read.withFacts).toBe(1);
  expect(checked.requests[2]).toEqual(checked.requests[3]);
  expect(checked.requests[6]).not.toEqual(checked.requests[7]);
  x.subjects[0].runId = 'superseded';
  expect((await run(x)).out.back.read.withFacts).toBe(0);
});
it('keeps tied projects outside a split boundary and counts the whole cohort', async () => {
  const x = source();
  x.catalog.push({ ...x.catalog[0], id: 'key3' });
  x.refs[1].scopeId = 'key3';
  const out = await budgetTrial(
    x,
    { first: [], back: [] },
    async (texts) => texts.map(() => [[1, 0]]),
    new Set(x.docs.map((d) => d.id)),
    async () => [],
    new Set(['id5']),
  );
  expect(out.first.all.total).toBe(6);
  expect(out.first.all.nearest.rank.hit).toBe(0);
  expect(out.calls).toBe(0);
});
it('retains triggerless targets in first-pass denominators and never grades a known binding as new coverage', async () => {
  const x = source();
  const out = await budgetTrial(
    x,
    { first: [], back: [{ meeting: 'id5', scope: 'key1' }] },
    encode,
    new Set(),
  );
  expect(out.first.blank.total).toBe(6);
  expect(out.first.blank.memory.rank.abstain).toBe(6);
  expect(out.back.covered).toBe(1);
  expect(out.back.blank.total).toBe(5);
});
it('keeps the prompts unchanged when only the held-out answer changes', async () => {
  const x = source();
  x.refs[5].scopeId = 'key0';
  expect((await run(x)).requests).toEqual((await run()).requests);
});

it.each(['unavailableCatalog', 'noEarlierSource', 'noBinding', 'filtered', 'reachable'] as const)(
  'separates missing project evidence after predictions freeze: %s',
  async (reason) => {
    const x = source();
    if (reason === 'unavailableCatalog') x.catalog[1].createdAt = stamp(8);
    if (reason === 'noEarlierSource') for (const i of [2, 3]) x.docs[i].family = 'id5';
    if (reason === 'noBinding') for (const i of [2, 3]) x.refs[i].boundAt = stamp(8);
    if (reason === 'filtered') for (const i of [2, 3]) x.docs[i].day = x.docs[5].day;
    const { out } = await run(x);
    expect(out.first.read.gaps[reason]).toBe(1);
    expect(Object.values(out.first.read.gaps).reduce((a, b) => a + b, 0)).toBe(out.first.read.reference);
  },
);
