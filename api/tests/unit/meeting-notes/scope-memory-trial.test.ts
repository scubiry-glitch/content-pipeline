import { expect, it } from 'vitest';
import { memoryTrial, checkedChoice, recordFor } from '../../../scripts/knowledge/meeting-memory-trial.js';
import type { LanguageInput } from '../../../src/modules/meeting-notes/scope/projectLanguage.js';

function history(): LanguageInput {
  const workspace = 'local';
  const docs = ['委托松林厂交付红铜浇铸件。', '要求松林厂验收红铜浇铸件。'].map((text, i) => {
    const day = '2025-03-0' + (i + 1);
    return {
      id: 'private-' + i,
      workspace,
      day,
      when: day + 'T00:00:00.000000Z',
      text: text + '<!--藏起来-->',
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
    anchors: [],
    subjects: [],
    deny: new Set(),
    catalog: [
      {
        workspace,
        kind: 'project',
        status: 'active',
        id: 'private-p',
        name: '不应出现在提示里',
        createdAt: '2024-01-01T00:00:00.000000Z',
      },
    ],
    refs: docs.map((d) => ({
      kind: 'project',
      meetingId: d.id,
      scopeId: 'private-p',
      boundAt: d.day + 'T01:00:00.000000Z',
    })),
  };
}
const run = (x = history(), observe = (s: string) => {}) =>
  memoryTrial(
    x,
    { first: [], back: [] },
    async (texts) => texts.map(() => [[1, 0]]),
    new Set(x.docs.map((d) => d.id)),
    async (xs, mode) => {
      observe(JSON.stringify(xs));
      return xs.map(() => (mode === 'memory-note' ? '红铜交付' : 'A11'));
    },
  );
it('checks both citation numbers, never falls back from malformed answers', () => {
  expect(checkedChoice('A11', 1, [1])).toBe(0);
  for (const s of ['B11', 'A12', 'A21', 'A01', 'A11 B11', '0', 'A1'])
    expect(checkedChoice(s, 1, [1])).toBeUndefined();
});
it('keeps private keys, comments, references and generated notes out of the report', async () => {
  const r = await run(history(), (s) => expect(s).not.toMatch(/private|藏起来|不应出现在/));
  expect(JSON.stringify(r)).not.toMatch(/松林|红铜|private/);
  expect(r.first.checked.gain.hit).toBe(1);
  expect(r.first.sample).toBe(1);
  expect(r.back.sample).toBe(2);
  expect(r.first.notes.links.same).toBe(1);
});
it('a later source assignment can explain a link without being assignable on arrival', async () => {
  const x = history();
  x.refs[0].boundAt = '2025-03-03T00:00:00.000000Z';
  const r = await run(x);
  expect(r.first.checked.links.same).toBe(1);
  expect(r.first.checked.gain.hit).toBe(0);
  expect(r.back.checked.gain.hit).toBe(2);
});
it('withdrawn references and held feedback batches cannot transfer ownership', async () => {
  const x = history();
  x.deny = new Set(['private-0:private-p']);
  expect((await run(x)).back.checked.gain.hit).toBe(0);
  const y = history();
  y.refs[0].boundAt = y.refs[1].boundAt;
  expect((await run(y)).back.sample).toBe(0);
});
it('discards late stage material and never imports another workspace', async () => {
  const x = history();
  const d = x.docs[0];
  x.subjects = [
    {
      id: 's',
      workspaceId: x.workspace,
      meetingId: d.id,
      runId: x.runs[0].runId!,
      createdAt: x.runs[0].at,
      entityType: 'company',
      entity: '厂',
      subject: '松林厂',
      predicate: '交付',
      object: '浇铸件',
      turns: [1],
      quote: '松林厂交付红铜浇铸件',
    },
  ];
  expect(recordFor(x, d, true, x.docs[1].when).stage).toBe(true);
  expect(recordFor(x, d, true, x.runs[0].at).stage).toBe(false);
  x.subjects[0].quote = '原始引文已经被撤销';
  expect(recordFor(x, d, true, x.docs[1].when).stage).toBe(false);
  d.workspace = 'foreign';
  expect((await run(x)).back.sample).toBe(0);
});

it('separates malformed replies from explicit abstentions and does not reuse notes as quotes', async () => {
  const x = history();
  const r = await memoryTrial(
    x,
    { first: [], back: [] },
    async (texts) => texts.map(() => [[1, 0]]),
    new Set(x.docs.map((d) => d.id)),
    async (xs, mode) => {
      if (mode === 'memory-note') return xs.map(() => '虚构旧事项');
      return xs.map((row, i) => {
        expect(JSON.stringify(row).includes('虚构旧事项')).toBe(i % 2 === 0);
        return i % 2 === 0 ? 'A12' : '0';
      });
    },
  );
  expect(r.first.notes.invalid).toBe(1);
  expect(r.first.checked.invalid).toBe(0);
  expect(r.first.checked.links.abstain).toBe(1);
  expect(r.first.notes.gain.hit).toBe(0);
});
it('keeps a projected project with no target reference out of the hit count', async () => {
  const x = history();
  x.refs = x.refs.slice(0, 1);
  const r = await run(x);
  expect(r.first.checked.gain.unknown).toBe(1);
  expect(r.first.checked.links.unknown).toBe(1);
  expect(r.first.checked.gain.hit).toBe(0);
});
