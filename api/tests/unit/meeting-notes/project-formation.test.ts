import { it, expect, vi } from 'vitest';
import { formProjects } from '../../../experiments/scope/models/projectFormation.js';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
function event(id: string, when = id, family = id, name = '青岚改造', work = '泵站阀门') {
  const lines = [
    name + '按计划推进' + work + '试验任务' + id,
    name + '委托工程组复核' + work + '验收清单' + id,
  ];
  const text = lines.join('\n\n');
  const turns = buildStage0({ content: text }).turns;
  const nodes = lines.map((t, i) => ({
    kind: 'mn.commitment',
    key: id + 'n' + i,
    text: t,
    sourceText: t,
    quote: t,
    originalAction: true,
    actor: 'x',
  }));
  const anchors = nodes.map((n, i) => ({
    workspace: 'w',
    meeting: id,
    key: n.key,
    turns: [turns.find((t) => t.text.includes(lines[i]))!.n],
  }));
  const d = {
    id,
    workspace: 'w',
    when,
    family,
    title: name + '周会',
    goals: ['提升' + work + '稳定性'],
    text,
    nodes,
    links: new Set<string>(),
  };
  return { d, anchors };
}
const a = event('1'),
  b = event('2'),
  c = event('3');
const judge = async (xs: unknown[], mode: string) =>
  xs.map(() => (mode === 'form-project' ? 'A' : '青岚改造'));
const enc = async (xs: string[]) => xs.map((t) => [t.includes('照明') ? [0, 1] : [1, 0]]);
const run = (es = [a, b], j: Parameters<typeof formProjects>[4] = judge) =>
  formProjects(
    'w',
    es.map((x) => x.d),
    es.flatMap((x) => x.anchors),
    enc,
    j,
  );
it('proposes a grounded working project without reading a directory and separates arrival from backfill', async () => {
  const r = await run();
  expect(r.first.map((p) => p.meeting)).toEqual(['2']);
  expect(r.first[0]).toMatchObject({ prior: '1', agreed: true, name: '青岚改造' });
  expect(r.first[0].nodes).toContain('2n0');
  expect(r.back.map((x) => x.meeting).sort()).toEqual(['1', '2']);
});
it('requires independent meetings and rejects future, simultaneous, duplicate and foreign evidence', async () => {
  for (const o of [
    event('2', '1'),
    event('2', '2', '1'),
    { ...b, d: { ...b.d, workspace: 'other' } },
    { ...b, d: { ...b.d, text: a.d.text } },
    { ...b, anchors: b.anchors.map((t) => ({ ...t, turns: [66] })) },
  ]) {
    expect((await run([a, o])).first).toEqual([]);
  }
  expect((await run([a, event('2', '1')])).back.length).toBe(2);
});
it('keeps a frozen earlier ranking and never lets a newer copy tune it', async () => {
  const before = await run();
  expect((await run([c, a, b])).first.find((x) => x.meeting === '2')).toEqual(before.first[0]);
});
it('separates common work from project identity and rejects invented or generic names', async () => {
  for (const name of ['项目', '虚构项目', '青岚改造，其他', '工程组']) {
    const p = (await run([a, b], async (xs, mode) => xs.map(() => (mode === 'form-project' ? 'A' : name))))
      .first[0];
    expect(p.agreed).toBe(true);
    expect(p.name).toBeUndefined();
  }
  const j = vi.fn(async (xs: unknown[]) => xs.map(() => 'B'));
  expect((await run([a, b], j)).first[0]).toMatchObject({ agreed: false });
  expect(j).toHaveBeenCalledTimes(1);
});
it('does not use generic responsibilities, incompatible purposes or duplicated turns', async () => {
  expect((await run([a, event('2', '2', '2', '北川新建', '照明设施')])).first).toEqual([]);
  expect((await run([a, { ...b, anchors: b.anchors.slice(0, 1) }])).first).toEqual([]);
  await expect(run([a, b], async () => [])).rejects.toThrow(/count/);
});
it('scores work continuity separately from later project names and refuses to count future corroboration', async () => {
  const { formationReport } = await import('../../../experiments/scope/meeting-formation.js');
  const result = await run();
  const scopes = [{ id: 'x', kind: 'project' as const, name: '青岚改造', createdAt: '3', status: 'active' }];
  const refs = ['1', '2'].map((meetingId) => ({ meetingId, scopeId: 'x', kind: 'project' }));
  const report = formationReport(result, [a.d, b.d], scopes, refs, new Set(), []);
  expect(report.early).toMatchObject({ total: 2, eligible: 1, approved: { same: 1 }, named: { matched: 1 } });
  expect(report.early.recalled).toBe(1);
  expect(JSON.stringify(report)).not.toMatch(/青岚|泵站|2n0/);
  const early = formationReport(
    result,
    [a.d, b.d],
    scopes.map((t) => ({ ...t, createdAt: '2' })),
    refs,
    new Set(),
    [],
  );
  expect(early.early.approved.same).toBe(0);
  expect(early.early.recalled).toBe(0);
});
it('freezes two independent sources and audits later arrivals without propagating through a third meeting', async () => {
  const { forecastGrowth } = await import('../../../experiments/scope/meeting-formation.js');
  const edge = (q: string, p: string) => ({
    workspace: 'w',
    meeting: q,
    prior: p,
    family: q,
    sourceFamily: p,
    when: q,
    sourceTime: p,
    nodes: ['a', 'b'],
    agreed: true,
    sharedOwner: false,
    common: 2,
    concordant: true,
  });
  const links = [edge('2', '1'), edge('3', '2'), edge('4', '3'), edge('5', '2')];
  const ref = (id: string) => (id === '5' ? 'p2' : 'p1');
  const result = forecastGrowth(links, ref, () => '6');
  expect(result).toMatchObject({ seeds: 1, consistent: 1, continued: 2, same: 1, conflict: 1, earlySame: 1 });
  expect(forecastGrowth([...links, { ...edge('6', '2'), family: '1' }], ref, () => '3').earlySame).toBe(0);
  expect(forecastGrowth([links[0], { ...links[1], when: '2' }], ref, () => '6').continued).toBe(0);
});
it('grows a named proposal only after another independent meeting confirms the same name', async () => {
  const { growProjects } = await import('../../../experiments/scope/models/projectFormation.js');
  const [link] = (await run()).first;
  const later = {
    ...link,
    meeting: '3',
    family: '3',
    when: '3',
    prior: '2',
    sourceFamily: '2',
    sourceTime: '2',
    nodes: ['3a', '3b'],
  };
  const [initial] = growProjects('w', [link]);
  expect(initial.name).toBeUndefined();
  const [mature] = growProjects('w', [later, link]);
  expect(mature.name).toBe('青岚改造');
  expect(mature.id).toBe(initial.id);
  expect(growProjects('elsewhere', [later, link])).toEqual([]);
  expect(growProjects('w', [link, { ...later, name: '其他工程' }])[0].name).toBeUndefined();
  expect(growProjects('w', [link, { ...later, name: undefined }])[0].name).toBeUndefined();
});
it('uses only the newest earlier independent record as a time-only control and abstains on ties', async () => {
  const { formationReport } = await import('../../../experiments/scope/meeting-formation.js');
  const r = await run();
  const catalog = [{ id: 'p', kind: 'project' as const, name: '青岚改造', createdAt: '3', status: 'active' }];
  const refs = ['1', '2'].map((meetingId) => ({ meetingId, scopeId: 'p', kind: 'project' }));
  const phase = (extra: (typeof a.d)[]) =>
    formationReport(r, [a.d, b.d, ...extra], catalog, refs, new Set(), []).early;
  expect(phase([]).chronological).toMatchObject({ same: 1, conflict: 0 });
  expect(phase([event('3', '1').d]).chronological.total).toBe(0);
  expect(phase([event('3', '1', '2').d]).chronological.same).toBe(1);
});
it('hides the quote and turn from retrieval and uses both only for checking the frozen result', async () => {
  const { auditTurnRecovery } = await import('../../../experiments/scope/meeting-turns.js');
  const trueRef = a.anchors;
  const scores = auditTurnRecovery('w', [a.d], trueRef);
  expect(scores.stage.strict).toMatchObject({ picked: 2, correct: 2 });
  const swapped = a.anchors.map((z, i) => ({ ...z, turns: a.anchors[1 - i].turns }));
  const wrong = auditTurnRecovery('w', [a.d], swapped);
  expect(wrong.stage.strict.picked).toBe(0);
  expect(wrong.legacy.strict.picked).toBe(0);
  const changed = { ...a.d, nodes: a.d.nodes.map((n, i) => ({ ...n, quote: a.d.nodes[1 - i].quote })) };
  expect(auditTurnRecovery('w', [changed], swapped).stage.strict).toMatchObject({ picked: 2, correct: 0 });
  expect(JSON.stringify(scores)).not.toMatch(/青岚|阀门|n0/);
});
it('does not credit duplicated turns or an isolated action as a second source', async () => {
  const { auditTurnRecovery } = await import('../../../experiments/scope/meeting-turns.js');
  const legacy = { ...a.d, nodes: a.d.nodes.map((n) => ({ ...n, originalAction: false, quote: undefined })) };
  expect(auditTurnRecovery('w', [legacy], []).legacy.strict.dual).toBe(1);
  expect(
    auditTurnRecovery('w', [{ ...legacy, text: legacy.text + '\n\n' + legacy.text }], []).legacy.strict
      .picked,
  ).toBe(0);
  expect(
    auditTurnRecovery('w', [{ ...legacy, nodes: [legacy.nodes[0], legacy.nodes[0]] }], []).legacy.strict.dual,
  ).toBe(0);
  expect(auditTurnRecovery('other', [legacy], []).legacy.strict.picked).toBe(0);
});
it('requires a distinctive phrase in the same turn and reports unverified legacy accuracy as unknown', async () => {
  const { auditTurnRecovery } = await import('../../../experiments/scope/meeting-turns.js');
  const raw = auditTurnRecovery('w', [a.d], a.anchors);
  expect(raw.stage.phrase.correct).toBe(2);
  const legacy = { ...a.d, nodes: a.d.nodes.map((n) => ({ ...n, originalAction: false, quote: undefined })) };
  expect(auditTurnRecovery('w', [legacy], []).legacy.phrase.correct).toBeNull();
  const pieces = legacy.nodes.map((n) => Array.from(n.text).join('啊')).join('\n\n');
  expect(auditTurnRecovery('w', [{ ...legacy, text: pieces }], []).legacy.phrase.picked).toBe(0);
});
it('rechecks the selected turn against another candidate without giving the encoder an answer key', async () => {
  const { reviewTurnRecovery } = await import('../../../experiments/scope/meeting-turns.js');
  const capture = vi.fn(async (xs: string[]) => xs.map((t) => [t.includes('委托') ? [1, 0] : [0, 1]]));
  const review = await reviewTurnRecovery('w', [a.d], a.anchors, capture);
  expect(review.stage.semantic).toMatchObject({ picked: 2, correct: 2 });
  expect(JSON.stringify(capture.mock.calls)).not.toContain('1n0');
  const tie = await reviewTurnRecovery('w', [a.d], a.anchors, async (xs) => xs.map(() => [[1, 0]]));
  expect(tie.stage.semantic.picked).toBe(0);
});
