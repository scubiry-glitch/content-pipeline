import { it, expect } from 'vitest';
import {
  workPeers,
  transferReport,
  type Sample,
} from '../../../scripts/knowledge/meeting-witness-transfer.js';
const workspace = 'w';
const name = '青禾集团';
const object = '地下水管验收';
const quote = name + '负责' + object + '的资料。';
const fact = {
  id: 'f',
  subject: name,
  predicate: '负责',
  object,
  workspaceId: workspace,
  meetingId: 'a',
  createdAt: '12',
  runId: 'run',
  quote,
  turns: [1],
};
const endpoint = { ...fact, side: 'subject' as const, entityType: 'company' as const, entity: 'org', name };
const source = { workspace, id: 'a', family: 'a', when: '10', text: quote };
const target = { ...source, id: 'b', family: 'b', when: '20', text: '今天请青禾集团更新地下水管验收结果。' };
const run = { workspace, meeting: 'a', at: '13', first: true, last: true, runId: 'run' };
const ref = { kind: 'project', meetingId: 'a', scopeId: 'p', boundAt: '14' };
const sample = (): Sample => ({
  workspace,
  docs: [{ ...source }, { ...target }],
  facts: [{ ...fact }],
  endpoints: [{ ...endpoint }],
  runs: [{ ...run }],
  triggers: new Set(['a', 'b']),
  catalog: [{ workspace, kind: 'project', id: 'p', name: '北院改造', createdAt: '01', status: 'active' }],
  base: { first: [], back: [] },
});
it('can find an old stage object and its actor in fresh speech without a current graph node', () => {
  const links = workPeers(sample(), true);
  expect(links).toEqual([
    expect.objectContaining({ meeting: 'b', source: 'a', subject: true, object: true, paired: true }),
  ]);
});
it.each([
  { family: 'a' },
  { when: '10' },
  { workspace: 'other' },
  { text: '<!--' + target.text + '-->' },
  { text: quote },
])('rejects a copy, time tie, invisible text or quote echo %j', (patch) => {
  const x = sample();
  Object.assign(x.docs[1], patch);
  expect(workPeers(x, true)).toEqual([]);
});
it('does not promote two unrelated statements into a pair', () => {
  const x = sample();
  x.docs[1].text = '青禾集团负责其他事项。\n\n地下水管验收由另一家公司负责。';
  expect(workPeers(x, true)).toMatchObject([{ subject: true, object: true, paired: false }]);
});
it('does not manufacture a subject or object from an unquoted interpretation', () => {
  const x = sample();
  x.facts[0].object = '飞行样本专业核验';
  x.docs[1].text += '飞行样本专业核验。';
  expect(workPeers(x, true)).toMatchObject([{ subject: true, object: false, paired: false }]);
  x.endpoints[0].entity = '';
  expect(workPeers(x, true)).toEqual([]);
});
it.each([
  { workspaceId: 'alien' },
  { runId: 'other' },
  { createdAt: '19' },
  { turns: [3] },
  { quote: '不存在的发言位置' },
])('rejects an untraceable fact %j', (patch) => {
  const x = sample();
  Object.assign(x.facts[0], patch);
  expect(workPeers(x, true)).toEqual([]);
});
it('does not use a later run at ingestion and permits a later independent witness on backfill', () => {
  const x = sample();
  x.runs[0].first = false;
  x.runs[0].at = '22';
  expect(workPeers(x, true)).toEqual([]);
  expect(workPeers(x, false)).toHaveLength(1);
});
it('distinguishes tied scope choices, delayed bindings and unknown references', async () => {
  const x = sample();
  const report = await transferReport(x, async () => ({
    refs: [{ ...ref, boundAt: '21' }],
    deny: new Set<string>(),
  }));
  expect(report.first.paired.gain.covered).toBe(0);
  expect(report.back.paired.gain.project.unknown).toBe(1);
  expect(report.back.replicated.gain.covered).toBe(0);
  expect(report.back.confirmedMisbindings).toBeNull();
  expect(JSON.stringify(report)).not.toContain(name);
});
it('does not let a denied choice, a future directory item or an unavailable trigger count as coverage', async () => {
  const x = sample();
  const run = () => transferReport(x, async () => ({ refs: [ref], deny: new Set<string>() }));
  expect((await run()).first.paired.gain.covered).toBe(1);
  expect(
    (await transferReport(x, async () => ({ refs: [ref], deny: new Set(['b:p']) }))).first.paired.veto,
  ).toBe(1);
  x.catalog[0].createdAt = '25';
  expect((await run()).first.paired.gain.covered).toBe(0);
  x.catalog[0].createdAt = '01';
  x.triggers = new Set(['a']);
  expect((await run()).first.paired.gain.covered).toBe(0);
});
it('requires actor and object in one statement on both sides', () => {
  const x = sample();
  const text = '青禾集团负责工地。明天讨论地下水管验收。';
  x.docs[0].text = text;
  x.facts[0].quote = text;
  x.endpoints[0].quote = text;
  expect(workPeers(x, true)).toMatchObject([{ subject: true, object: true, paired: false }]);
});
function more() {
  const x = sample();
  x.docs.push({ ...source, id: 'c', family: 'c', text: '青禾集团协助地下水管验收和管理。' });
  const second = { ...fact, id: 'f2', meetingId: 'c', runId: 'run-c', quote: x.docs[2].text };
  x.facts.push(second);
  x.endpoints.push({ ...endpoint, ...second });
  x.runs.push({ ...run, meeting: 'c', runId: 'run-c' });
  return x;
}
it('two different sources must identify the same project, regardless of order', async () => {
  const x = more();
  const feedback = async () => ({ refs: [ref, { ...ref, meetingId: 'c' }], deny: new Set<string>() });
  const r = await transferReport(x, feedback);
  expect(r.first.replicated.gain.project.unknown).toBe(1);
  x.docs.reverse();
  x.facts.reverse();
  expect(await transferReport(x, feedback)).toEqual(r);
  x.docs[0].family = 'a';
  expect((await transferReport(x, feedback)).first.replicated.gain.covered).toBe(0);
});
it('abstains if sources point to competing projects and never resolves a tie with the target veto', async () => {
  const x = more();
  x.catalog.push({ ...x.catalog[0], id: 'q' });
  const r = await transferReport(x, async () => ({
    refs: [ref, { ...ref, scopeId: 'q', meetingId: 'c' }],
    deny: new Set(['b:q']),
  }));
  expect(r.first.paired).toMatchObject({ conflict: 1, gain: { covered: 0 } });
});
it('will not reassign an already covered target or inflate support with its own manual binding', async () => {
  const x = sample();
  x.base.first.push({ meeting: 'b', scope: 'p' });
  const r = await transferReport(x, async () => ({
    refs: [ref, { ...ref, meetingId: 'b' }],
    deny: new Set<string>(),
  }));
  expect(r.first.paired.gain.covered).toBe(0);
  expect(r.back.paired.gain.project.hit).toBe(1);
  expect(r.back.replicated.gain.covered).toBe(0);
});
