import { it, expect } from 'vitest';
import { directoryStudy, directoryCheck } from '../../../scripts/knowledge/meeting-model-directory.js';
const scope = (id: string, name: string, createdAt = '1') => ({
  id,
  name,
  createdAt,
  workspace: 'w',
  status: 'active',
  kind: 'project' as const,
});
const doc = {
  id: 'hidden-id',
  workspace: 'w',
  when: '2',
  title: '例会',
  text: '验收仓库新货架，投用后确认回款',
  nodes: [
    { quote: '验收仓库新货架', sourceText: '货架验收', originalAction: true },
    { quote: '含有未核实的引文', sourceText: '未核实', originalAction: true },
  ],
};
const base = {
  workspace: 'w',
  catalog: [
    scope('p', '青山'),
    { ...scope('q', '北风', '2'), kind: 'client' as const },
    { ...scope('x', '外部'), workspace: 'z' },
    { ...scope('y', '归档'), status: 'blocked' },
  ],
  docs: [doc, { ...doc, id: 'z', title: '外部资料', workspace: 'z' }],
  refs: [{ meetingId: doc.id, scopeId: 'p', kind: 'project' }],
  deny: new Set<string>(),
  roots: new Set<string>(),
  baseline: { first: [], back: [] },
};
const run = (reply: string, patch: Partial<Parameters<typeof directoryStudy>[0]> = {}) =>
  directoryStudy({ ...base, ...patch }, async (cases) => cases.map(() => reply));
it('offers the full eligible directory without lexical gating, hides labels, IDs and future scopes', async () => {
  const r = await directoryStudy(base, async (cases) => {
    expect(cases).toHaveLength(2);
    expect(JSON.stringify(cases)).not.toMatch(/外部|归档|未核实|hidden-id|scopeId/);
    expect(JSON.stringify(cases[0])).not.toContain('北风');
    expect(JSON.stringify(cases[1])).toContain('北风');
    return ['1:1', '1:1'];
  });
  expect(r.first.model.project.hit).toBe(1);
  expect(r.first.implicit.verified).toBe(1);
  expect(r.first.added.covered).toBe(1);
  expect(JSON.stringify(r)).not.toMatch(/青山|hidden-id|货架/);
});
it('counts refusals, out-of-range citations and rejected choices without substitutes', async () => {
  for (const reply of ['0', '1:9', '2:1', '1:1 2:1', '1:0', '1:1多余内容'])
    expect((await run(reply)).first.model.covered).toBe(0);
  expect((await run('1:1', { deny: new Set([doc.id + ':p']) })).first.veto).toBe(1);
});
it('scores misbinding and missing references by kind and never overwrites a baseline choice', async () => {
  const r = await run('1:1', {
    catalog: [scope('p', '青山'), scope('q', '北风')],
    refs: [{ meetingId: doc.id, scopeId: 'q', kind: 'project' }],
    baseline: { first: [{ meeting: doc.id, scope: 'q' }], back: [] },
  });
  expect(r.first.model.project.conflict).toBe(1);
  expect(r.first.added.covered).toBe(0);
  expect(r.first.combined.project.hit).toBe(1);
  expect((await run('1:1', { refs: [] })).first.model.project.unknown).toBe(1);
});
it('keeps unanswerable meetings in the denominator and does not call a model with empty evidence', async () => {
  const r = await directoryStudy({ ...base, docs: [{ ...doc, text: '', nodes: [] }] }, async () => {
    throw Error('empty');
  });
  expect(r.first).toMatchObject({ total: 1, asked: 0, model: { covered: 0 } });
});
it('uses numbered transcript excerpts if staged citations are absent, and reuses identical prompts', async () => {
  const r = await directoryStudy(
    { ...base, docs: [{ ...doc, nodes: [] }], catalog: [scope('p', '青山')] },
    async (cases) => {
      expect(cases).toHaveLength(1);
      expect(JSON.stringify(cases)).toContain('验收仓库');
      return ['1:1'];
    },
  );
  expect(r.first.staged).toBe(0);
  expect(r.back.model.covered).toBe(1);
});
it('fails closed on model batch misalignment', async () => {
  await expect(directoryStudy(base, async () => [])).rejects.toThrow(/batch/);
});
it('keeps one version per family and separates order from summary with a fixed citation menu', async () => {
  const d = { ...doc, family: 'same', goals: ['target'], decisionSummary: 'decision' };
  const audit = await directoryCheck({ ...base, docs: [d, { ...d, id: 'version' }] }, async (cases) => {
    expect(cases).toHaveLength(3);
    expect(cases[0].目录[0]).toContain('青山');
    expect(cases[1].目录[0]).toContain('北风');
    expect(cases[2].目录).toEqual(cases[0].目录);
    expect(cases.every((t) => t.本场证据.join() === cases[0].本场证据.join())).toBe(true);
    expect(JSON.stringify(cases[0])).not.toContain('target');
    expect(JSON.stringify(cases[2])).toContain('decision');
    return ['1:1', '2:1', '2:1'];
  });
  expect(audit.order.same.covered).toBe(1);
  expect(audit.context.changed).toBe(1);
  expect(audit.stable.covered).toBe(0);
  expect(JSON.stringify(audit)).not.toContain('decision');
});
it('does not count repeated abstentions or invalid citations as stable decisions', async () => {
  const audit = await directoryCheck(base, async (cases) => cases.map(() => '0'));
  expect(audit.order.same.covered).toBe(0);
  expect(audit.stable.covered).toBe(0);
  expect(audit.contextProvided).toBe(0);
});
it('can return exact directory names directly, without positional identifiers', async () => {
  const audit = await directoryCheck(
    base,
    async (cases) => {
      expect(cases[0].目录).toEqual(['项目 青山', '相关方 北风']);
      return cases.map(() => '青山|1');
    },
    true,
  );
  expect(audit.stable.project.hit).toBe(1);
});
it('rejects ambiguous, invented or uncited names', async () => {
  for (const reply of ['青山|1', '不存在|1', '北风|10', '北风|0', '北风|1|1']) {
    const audit = await directoryCheck(
      { ...base, catalog: [...base.catalog, scope('third', '青山')] },
      async (cases) => cases.map(() => reply),
      true,
    );
    expect(audit.base.covered).toBe(0);
  }
});
