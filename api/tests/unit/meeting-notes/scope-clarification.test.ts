import { it, expect } from 'vitest';
import { clarify, choose } from '../../../scripts/knowledge/meeting-clarification.js';
function fixture(): Parameters<typeof clarify>[0] {
  const workspace = 'w';
  const docs = Array.from({ length: 6 }, (_, i) => ({
    id: String(i),
    family: String(i),
    workspace,
    when: String(i + 1) + '0',
    text: (i % 2 ? '潜水灯电源' : '舞台装置') + '验收第' + i + '号材料',
  }));
  const runs = docs.map((d) => ({
    workspace,
    meeting: d.id,
    at: d.when + '1',
    first: true,
    last: true,
    runId: 'r' + d.id,
    snapshot: null,
  }));
  const facts = docs.map((d, i) => ({
    id: 'f' + i,
    workspaceId: workspace,
    meetingId: d.id,
    runId: runs[i].runId,
    createdAt: d.when + '1',
    subject: i % 2 ? '潜水灯' : '舞台装置',
    predicate: '验收',
    object: '材料',
    turns: [1],
    quote: d.text,
  }));
  return {
    workspace,
    docs,
    runs,
    facts,
    finished: new Map(runs.map((r) => [r.meeting, r.at])),
    catalog: ['甲项目', '乙项目'].map((name, i) => ({
      workspace,
      id: 'p' + i,
      name,
      kind: 'project' as const,
      createdAt: '01',
      status: 'active',
    })),
    base: { first: [], back: [] },
  };
}
const labels = () => ({
  deny: new Set<string>(),
  refs: fixture().docs.map((d, i) => ({
    meetingId: d.id,
    kind: 'project',
    scopeId: 'p' + (i % 2),
    boundAt: '35',
  })),
});
it('spends questions on distinct groups, not several redundant meetings', () => {
  const M = [
    [1, 0.95, 0],
    [0.95, 1, 0],
    [0, 0, 1],
  ];
  expect(choose([0, 1, 2], (i, j) => M[i][j], 2)).toEqual([0, 2]);
  expect(choose([], () => 1, 10)).toEqual([]);
});
it('scores only later families, never the answers themselves', async () => {
  const r = await clarify(fixture(), async () => labels());
  expect(r.total).toBe(6);
  expect(r.targets).toBe(3);
  expect(r.first.active.asked).toBe(3);
  expect(r.first.active.answered).toBe(3);
  expect(r.first.active.nearest.hit).toBe(3);
  expect(r.first.active.agree.hit).toBe(3);
  expect(JSON.stringify(r)).not.toContain('潜水灯');
});
it('withholds future answers in the actual first run but measures asking earlier separately', async () => {
  const f = labels();
  f.refs.forEach((r) => (r.boundAt = '99'));
  const r = await clarify(fixture(), async () => f);
  expect(r.first.observed!.answered).toBe(0);
  expect(r.first.active.answered).toBe(3);
  expect(r.back.active.answered).toBe(3);
});
it('keeps late projects out of the hypothetical initial directory', async () => {
  const x = fixture();
  x.catalog[0].createdAt = '40';
  const r = await clarify(x, async () => labels());
  expect(r.first.active.answered).toBe(1);
  expect(r.back.active.answered).toBe(3);
});
it('excludes same-family copies, foreign rows and already-covered targets from new gain', async () => {
  const x = fixture();
  x.docs[3].family = '0';
  x.docs.push({ ...x.docs[0], workspace: 'other', id: 'private' });
  x.base.first.push({ meeting: '4', scope: 'p0' });
  const r = await clarify(x, async () => labels());
  expect(r.total).toBe(6);
  expect(r.families).toBe(5);
  expect(r.targets).toBe(3);
  expect(r.first.active.nearest.hit).toBe(3);
  expect(r.first.active.gain.hit).toBe(2);
});
it.each(['wrong run', 'wrong ws', 'future', 'hidden', 'wrong quote', 'wrong turn'])(
  'rejects invalid Stage evidence %s',
  async (why) => {
    const x = fixture();
    for (const f of x.facts) {
      if (why === 'wrong run') f.runId = 'foreign';
      if (why === 'wrong ws') f.workspaceId = 'other';
      if (why === 'future') f.createdAt = '99';
      if (why === 'wrong quote') f.quote = '无此证据';
      if (why === 'wrong turn') f.turns = [9];
    }
    if (why === 'hidden') for (const d of x.docs) d.text = '<!--' + d.text + '--> 其他';
    const r = await clarify(x, async () => labels());
    expect(r.first.active.agree.hit).toBe(0);
    expect(r.first.stage).toBe(0);
  },
);
it('counts rejected choices before the veto without promoting another answer', async () => {
  const f = labels();
  f.deny.add('3:p1');
  f.refs = f.refs.filter((r) => r.meetingId !== '5');
  const r = await clarify(fixture(), async () => f);
  expect(r.first.active.nearest.rejected).toBe(1);
  expect(r.first.active.nearest.unknown).toBe(1);
});
it('does not ask on the day of the split or select later copies as earlier examples', async () => {
  const x = fixture();
  x.docs[2].when = x.docs[3].when;
  const r = await clarify(x, async () => labels());
  expect(r.targets).toBe(4);
  expect(r.first.active.asked).toBe(2);
});
it('does not let ambiguous source feedback or future runs choose the example', async () => {
  const f = labels();
  f.refs.push({ ...f.refs[1], scopeId: 'p0' });
  const x = fixture();
  x.runs[0].at = '99';
  x.finished = new Map(x.finished).set('0', '99');
  const r = await clarify(x, async () => f);
  expect(r.first.active.asked).toBe(2);
  expect(r.first.active.answered).toBe(1);
});
it('separates missing answers from mistakes with the right project available', async () => {
  const x = fixture();
  const f = labels();
  f.refs = f.refs.filter((t) => t.meetingId !== '5');
  f.refs.find((t) => t.meetingId === '3')!.scopeId = 'absent';
  x.catalog.push({ ...x.catalog[0], id: 'absent' });
  const r = await clarify(x, async () => f);
  expect(r.back.active.reference).toEqual({ reachable: 1, missing: 1, unknown: 1 });
  expect(r.back.active.nearest.conflict).toBe(1);
});
it('never splits a bulk import to manufacture earlier experience', async () => {
  const x = fixture();
  for (const d of x.docs) d.when = '2026-01-01T01:00:00Z';
  const r = await clarify(x, async () => labels());
  expect(r.first.active.asked).toBe(0);
  expect(r.targets).toBe(6);
});
it('compares the disclosed project definition against the same answer list, excluding future scopes', async () => {
  const x = fixture();
  x.catalog[0].description = '舞台装置';
  x.catalog[1].description = '潜水灯电源';
  x.catalog.push({ ...x.catalog[1], id: 'unasked' });
  const r = await clarify(x, async () => labels());
  expect(r.first.active.dossier.hit).toBe(3);
  expect(r.back.active.dossier.hit).toBe(3);
  expect(r.first.active.name.abstain).toBe(3);
  expect(r.first.active.dossierGain.hit).toBe(3);
});
it('does not resolve a tie in business descriptions with an arbitrary choice', async () => {
  const x = fixture();
  x.catalog[0].description = x.catalog[1].description = '舞台装置潜水灯电源';
  const r = await clarify(x, async () => labels());
  expect(r.back.active.dossier.abstain).toBe(3);
});
