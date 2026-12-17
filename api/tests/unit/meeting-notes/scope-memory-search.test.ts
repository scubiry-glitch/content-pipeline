import { expect, it } from 'vitest';
import { businessMemoryStudy } from '../../../scripts/knowledge/meeting-business-memory.js';
import { searchIndex } from '../../../scripts/knowledge/meeting-project-access.js';
import { fictionalSearch, fullLedger } from '../../../scripts/knowledge/meeting-search-fixture.js';
import { searchTrial, type Prompt } from '../../../scripts/knowledge/meeting-memory-search.js';
import type { LanguageInput } from '../../../src/modules/meeting-notes/scope/projectLanguage.js';

function fixture(): LanguageInput {
  const workspace = 'home';
  const docs = ['旧柜质保', '采购纸箱', '换班报表', '校对巡演', '复测电压'].map((line, i) => {
    const day = '2025-07-0' + (i + 1);
    return {
      id: 'private' + i,
      workspace,
      when: day + 'T00:00:00.000000Z',
      day,
      nodes: [],
      text: line + '确认交付。<!-- 标签秘密 -->',
    };
  });
  const runs = docs.map((d) => ({
    workspace,
    meeting: d.id,
    at: d.when,
    runId: d.id,
    first: true,
    last: true,
  }));
  return {
    workspace,
    docs,
    runs,
    subjects: [],
    anchors: [],
    finished: new Map(runs.map((r) => [r.meeting, r.at])),
    deny: new Set(),
    catalog: ['甲秘密', '乙秘密'].map((name, i) => ({
      id: 'key' + i,
      workspace,
      name,
      status: 'active',
      kind: 'project',
      createdAt: i ? '2025-07-01T00:00:00.000000Z' : '2025-07-06T00:00:00.000000Z',
    })),
    refs: docs.map((d, i) => ({
      meetingId: d.id,
      kind: 'project',
      scopeId: i === 0 || i === 4 ? 'key0' : 'key1',
      boundAt: i === 0 ? '2025-07-07T00:00:00.000000Z' : i === 4 ? '2025-07-08T00:00:00.000000Z' : d.when,
    })),
  };
}
function select(p: Prompt) {
  const key = Object.entries(p.候选).find(([, v]) => JSON.stringify(v).includes('旧柜'))?.[0];
  return key ? key + '11' : '0';
}
async function run(x = fixture(), choose = select) {
  const seen: Prompt[] = [];
  const report = await searchTrial(
    x,
    { first: [], back: [] },
    async (texts) =>
      texts.map((t) => [
        [
          1,
          t.includes('旧柜')
            ? 5
            : t.includes('采购')
              ? 4
              : t.includes('换班')
                ? 3
                : t.includes('校对')
                  ? 2
                  : 1,
        ],
      ]),
    new Set(x.docs.map((d) => d.id)),
    async (ps) => {
      seen.push(...ps);
      return ps.map(choose);
    },
    new Set(['private4']),
  );
  return { report, seen };
}
it('queries past the three leaders and projects only the frozen source after registration', async () => {
  const { report, seen } = await run();
  expect(report.sample).toBe(1);
  expect(report.all).toMatchObject({
    opened: 1,
    outside: 1,
    plain: { hit: 0 },
    memory: { hit: 0 },
    delayed: { hit: 0 },
    both: { hit: 1, conflict: 0 },
  });
  expect(seen).toHaveLength(3);
  expect(JSON.stringify(seen)).not.toMatch(/秘密|key0|private|2025-07-06/);
  expect(JSON.stringify(report)).not.toMatch(/旧柜|2025|private/);
});
it('does not displace a prior choice or create a link on an invalid citation', async () => {
  const { report } = await run(fixture(), () => 'A99');
  expect(report.all).toMatchObject({ opened: 0, invalid: 2, both: { abstain: 1 } });
});
it('does not manufacture support on withdrawal, veto, simultaneous arrival, or cross-workspace copies', async () => {
  for (const mode of ['withdrawn', 'denied', 'simultaneous', 'foreign', 'batch', 'copy']) {
    const x = fixture();
    if (mode === 'withdrawn') x.refs.shift();
    if (mode === 'denied') x.deny = new Set(['private4:key0']);
    if (mode === 'simultaneous') x.docs[0].when = x.docs[4].when;
    if (mode === 'foreign') x.docs[0].workspace = 'other';
    if (mode === 'batch') x.refs[0].boundAt = x.refs[4].boundAt;
    if (mode === 'copy') x.docs[0].family = 'private4';
    const { report, seen } = await run(x);
    expect(report.all.both.hit).toBe(0);
    if (!['withdrawn', 'denied'].includes(mode)) expect(JSON.stringify(seen)).not.toContain('旧柜');
  }
});
it('reports disagreements and no reference independently, counting back gains only on back blanks', async () => {
  const x = fixture();
  x.refs[4].scopeId = 'key1';
  expect((await run(x)).report.all.both.conflict).toBe(1);
  x.refs.pop();
  const { report } = await run(x);
  expect(report.all.both.unknown).toBe(1);
  expect(report.unnamed.total).toBe(0);
});
it('never uses a current project label to determine what a model sees', async () => {
  const a = await run();
  const x = fixture();
  x.refs[4].scopeId = 'key1';
  expect((await run(x)).seen).toEqual(a.seen);
});
it('rejects a partial batch', async () => {
  const x = fixture();
  await expect(
    searchTrial(
      x,
      { first: [], back: [] },
      async (t) => t.map((_, i) => [[1, i]]),
      new Set(x.docs.map((d) => d.id)),
      async () => [],
    ),
  ).rejects.toThrow(/incomplete/);
});

it('keeps the fictional model blind to the directory and late links, with independent control questions', async () => {
  const fixture = fictionalSearch();
  const { x, targets, controls } = fixture;
  expect(targets.size).toBe(14);
  expect(controls.size).toBe(2);
  const prompts: Prompt[] = [];
  const result = await searchTrial(
    x,
    { first: [], back: [] },
    async (texts) => texts.map((_, i) => [[1, i + 1]]),
    new Set(x.docs.map((d) => d.id)),
    async (batch) => {
      prompts.push(...batch);
      return batch.map(() => '0');
    },
    targets,
  );
  expect(result.all.plain.abstain).toBe(14);
  expect(result.unnamed.total).toBe(12);
  expect(prompts).toHaveLength(28);
  expect(JSON.stringify(prompts)).not.toMatch(/密档|fake-id|key-/);
  expect(result.all.laterPossible + result.all.extraPossible).toBe(12);
});

it('keeps the original answers fixed in the distractor arm and does not disclose project ids', () => {
  const a = fictionalSearch(),
    b = fictionalSearch(true);
  expect(a.x.refs).toEqual(b.x.refs);
  expect(b.x.docs.slice(-14)).not.toEqual(a.x.docs.slice(-14));
  expect(b.x.docs.slice(0, 15)).toEqual(a.x.docs.slice(0, 15));
  expect(b.x.docs.slice(-2)).toEqual(a.x.docs.slice(-2));
});

it('tests whether a single read of the same full ledger explains the gain', () => {
  const r = fullLedger(true);
  expect(JSON.stringify(r.prompt)).not.toMatch(/fake-id|key-|密档|2025-03-24/);
  expect(r.prompt.历史).toHaveLength(15);
  expect(r.prompt.本场).toHaveLength(14);
  expect(r.score(Array(14).fill('0'))).toMatchObject({ early: 0, late: 0, falseLink: 0 });
  expect(r.score(Array(14).fill('A11'))).toMatchObject({ falseLink: 2 });
  expect(() => r.score(['A11'])).toThrow();
});

it('measures the entire historical opportunity using exactly the same archive budget as the model', async () => {
  const x = fixture();
  const r = await businessMemoryStudy(
    x,
    { first: [], back: [] },
    async (texts) =>
      texts.map((t) => [
        [
          1,
          t.includes('旧柜')
            ? 5
            : t.includes('采购')
              ? 4
              : t.includes('换班')
                ? 3
                : t.includes('校对')
                  ? 2
                  : 1,
        ],
      ]),
    new Set(x.docs.map((d) => d.id)),
  );
  const a = r.access.unnamedFirstBlank;
  expect(a.delayed.indexed).toBe(a.delayed.possible + 1);
  expect(a.first.indexed).toBe(a.first.possible);
  const pool = Array.from({ length: 30 }, (_, i) => String(i));
  expect(searchIndex(pool.slice(0, 3), pool)).toEqual(pool.slice(3, 15));
  expect(searchIndex([], pool)).toHaveLength(0);
});

it('separates current coverage from first blanks even when waiting reveals a known project', async () => {
  const x = fixture();
  const a = await searchTrial(
    x,
    { first: [], back: [{ meeting: 'private4', scope: 'key0' }] },
    async (texts) => texts.map((_, i) => [[1, i + 1]]),
    new Set(x.docs.map((d) => d.id)),
    async (ps) => ps.map(select),
    new Set(['private4']),
  );
  expect(a.firstBlank.total).toBe(1);
  expect(a.backBlank.total).toBe(0);
  expect(a.all.both.hit).toBe(1);
});
it('will not turn a lookup into a vote when a second read rejects that candidate', async () => {
  const { report } = await run(fixture(), (p) => (Object.keys(p.候选).length === 4 ? '0' : select(p)));
  expect(report.all.opened).toBe(1);
  expect(report.all.both.abstain).toBe(1);
  expect(report.all.outside).toBe(0);
});
it('uses the same frozen cases when given the sources in reverse order', async () => {
  const x = fixture();
  const before = await run(x);
  x.docs.reverse();
  x.refs.reverse();
  x.runs.reverse();
  expect(await run(x)).toEqual(before);
});
