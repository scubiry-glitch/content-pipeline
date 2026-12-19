import { expect, it, vi } from 'vitest';
import { unseenReport } from '../../../experiments/scope/meeting-unseen.js';

const fresh = '2026-12-17T13:00:00.000000Z';
const earlier = '2026-12-17T12:59:59.999999Z';
function sample(): Parameters<typeof unseenReport>[0] {
  const docs = [
    ['old', earlier, 'shared'],
    ['copy', fresh, 'shared'],
    ['missing', '', 'unknown'],
    ['duplicate', fresh, 'new'],
    ['fresh', fresh, 'new'],
    ['empty', fresh, 'empty'],
  ].map(([id, when, family]) => ({ workspace: 'local', id, when, family }));
  docs.push({ workspace: 'foreign', id: 'foreign', when: fresh, family: 'outside' });
  const catalog = ['secret-project', 'other'].map((id) => ({
    workspace: 'local',
    kind: 'project' as const,
    name: id,
    id,
    status: 'active',
    createdAt: earlier,
  }));
  const rows = docs.filter((d) => d.id !== 'empty').map((d) => ({ meeting: d.id, scope: 'secret-project' }));
  return { workspace: 'local', docs, catalog, base: { first: rows.slice(), back: rows.slice() } };
}
const feedback = async () => ({
  refs: [{ meetingId: 'fresh', kind: 'project', scopeId: 'other' }],
  deny: new Set<string>(),
});
it('counts every new arrival but isolates old families and keeps unlabelled meetings in the denominator', async () => {
  const r = await unseenReport(sample(), feedback);
  expect(r).toMatchObject({ visible: 6, undated: 1, arrivals: 4, priorCopies: 1, families: 2, total: 3 });
  expect(r.first.afterVeto).toMatchObject({ covered: 2, project: { hit: 0, conflict: 1, unknown: 1 } });
  expect(r.back.afterVeto).toEqual(r.first.afterVeto);
  expect(r.confirmedMisbindings).toBeNull();
  expect(JSON.stringify(r)).not.toContain('secret-project');
});
it('freezes predictions before seeing references and retains vetoed proposals in the raw audit', async () => {
  const x = sample();
  const load = vi.fn(async () => {
    x.base.first.length = 0;
    x.base.back.length = 0;
    return { refs: [], deny: new Set(['fresh:secret-project']) };
  });
  const r = await unseenReport(x, load);
  expect(load).toHaveBeenCalledTimes(1);
  for (const pass of [r.first, r.back]) {
    expect(pass.raw.covered).toBe(2);
    expect(pass.rejected.project).toBe(1);
    expect(pass.afterVeto.covered).toBe(1);
  }
});
it('excludes a family if a pre-filtered sibling was in earlier data or has no timestamp', async () => {
  const x = sample();
  const before = [
    ...x.docs,
    { workspace: 'local', id: 'excluded', when: earlier, family: 'new' },
    { workspace: 'local', id: 'lost', when: '', family: 'empty' },
  ];
  const r = await unseenReport(x, feedback, before);
  expect(r).toMatchObject({ total: 0, families: 0, priorCopies: 4, first: { afterVeto: { covered: 0 } } });
});
it('does not leak a same-named family in a different workspace or let it suppress local evaluation', async () => {
  const x = sample();
  x.docs.push({ workspace: 'foreign', id: 'old2', when: earlier, family: 'new' });
  expect((await unseenReport(x, feedback)).total).toBe(3);
});
it('an unparseable date cannot make a family appear unseen', async () => {
  const x = sample();
  x.docs.push({ workspace: 'local', id: 'bad', when: 'not-a-time', family: 'new' });
  expect(await unseenReport(x, feedback)).toMatchObject({ undated: 2, total: 1 });
});
