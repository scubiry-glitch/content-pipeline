import { it, expect, vi } from 'vitest';
import {
  traceActions,
  readActionAnchors,
  chooseSources,
} from '../../../src/modules/meeting-notes/scope/actionSources.js';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
const catalog = ['青岚改造', '北川扩建', '东山水务'].map((name, i) => ({
  id: String(i),
  name,
  kind: i === 2 ? ('client' as const) : ('project' as const),
  status: 'active',
  createdAt: '1',
}));
function doc(lines: string[]) {
  const text = lines.join('\n\n');
  const body = buildStage0({ content: text }).turns;
  const nodes = lines.map((l, i) => ({
    key: 'mn.commitment:' + i,
    text: l,
    quote: l,
    sourceText: l,
    kind: 'mn.commitment',
    originalAction: true,
    actor: 'responsible',
  }));
  const anchors = nodes.map((n, i) => ({
    workspace: 'w',
    meeting: 'q',
    key: n.key,
    turns: [body.find((t) => t.text.includes(lines[i]))!.n],
  }));
  return {
    d: {
      workspace: 'w',
      id: 'q',
      title: '例会',
      text,
      when: '3',
      nodes,
      goals: [],
      links: new Set<string>(),
    },
    anchors,
  };
}
const one = '青岚改造的阀门报告本周完成',
  two = '青岚改造的水压测试周五开始',
  other = '北川扩建的设备清单周三定稿',
  client = '东山水务负责阀门检修记录';
const judge = async (cases: unknown[], mode: string) =>
  cases.map(() => (mode === 'action-scope' ? 'A' : 'Y'));
async function run(
  { d, anchors } = doc([one, two]),
  deny: string[] = [],
  model: Parameters<typeof traceActions>[6] = judge,
  protectedNames: string[] = [],
) {
  return traceActions('w', [d], catalog, new Set(deny), protectedNames, anchors, model);
}
it('uses the corresponding action and quoted turn independently of the meeting title', async () => {
  const { links } = await run();
  expect(links).toHaveLength(2);
  expect(links[0]).toMatchObject({
    scope: '0',
    turn: 1,
    key: 'mn.commitment:0',
    direct: true,
    verified: true,
  });
  expect(chooseSources(links, true)).toEqual([{ meeting: 'q', scope: '0', kind: 'project' }]);
});
it('isolates work from different projects and never lends a title or a neighbouring turn to an action', async () => {
  const xs = doc([one, other, '本周安排新的排水设备测试']);
  xs.d.title = '青岚改造';
  const { links } = await run(xs);
  expect(links.map((l) => [l.key, l.scope])).toEqual([
    ['mn.commitment:0', '0'],
    ['mn.commitment:1', '1'],
  ]);
  expect(chooseSources(links, false)).toEqual([]);
});
it('requires actual quoted anchors and respects corrections, active workspace and protected names', async () => {
  const x = doc([one, two]);
  for (const r of [
    await run({ ...x, anchors: x.anchors.map((a) => ({ ...a, turns: [99] })) }),
    await run(x, ['q:0']),
    await run({ ...x, d: { ...x.d, workspace: 'other' } }),
    await run({ ...x, anchors: x.anchors.map((a) => ({ ...a, workspace: 'other' })) }),
    await run({ ...x, d: { ...x.d, nodes: x.d.nodes.map((n) => ({ ...n, originalAction: false })) } }),
    await run(x, [], judge, ['青岚改造']),
  ])
    expect(r.links).toEqual([]);
});
it('blocks single mentions, invalid model responses, duplicate evidence and unavailable catalogs', async () => {
  const { links } = await run();
  expect(chooseSources([links[0], { ...links[0], key: 'other' }], false)).toHaveLength(0);
  expect(
    chooseSources(
      links.map((l) => ({ ...l, existing: false })),
      true,
    ),
  ).toHaveLength(0);
  expect(
    chooseSources(
      links.map((l) => ({ ...l, existing: false })),
      false,
    ),
  ).toHaveLength(1);
  expect((await run(undefined, [], async (xs) => xs.map(() => 'N'))).links.some((l) => l.verified)).toBe(
    false,
  );
  await expect(run(undefined, [], async () => [])).rejects.toThrow(/count/);
});
it('checks receiving parties independently from projects', async () => {
  const { links } = await run(doc([client, '东山水务负责收取改造验收报告']), [], async (xs, role) =>
    xs.map(() => (role === 'action-scope' ? 'B' : 'Y')),
  );
  expect(chooseSources(links, true)).toEqual([{ meeting: 'q', scope: '2', kind: 'client' }]);
});
it('reads only scoped visible Stage nodes and agenda memberships', async () => {
  const query = vi.fn(async (_s: string, _args?: unknown[]) => ({ rows: [] }));
  await readActionAnchors({ query }, 'w', ['q']);
  expect(query).toHaveBeenCalled();
  for (const [sql, args] of query.mock.calls) {
    expect(sql).toContain('workspace_id=$1');
    expect(sql).toContain('ANY($2::text[])');
    expect(sql).toContain('retracted_at IS NULL');
    expect(args).toEqual(['w', ['q']]);
  }
});
it('keeps original turn numbers beyond the preview and refuses stale or duplicated citations', async () => {
  const d = doc([
    ...Array.from({ length: 45 }, (_, i) => String(i) + '会前材料'.repeat(100)),
    one,
    '额外材料'.repeat(100),
    two,
  ]);
  const { links } = await run(d);
  expect(chooseSources(links, true)).toHaveLength(1);
  const changed = { ...d, d: { ...d.d, text: d.d.text.replace(one, one + '。' + one) } };
  expect(chooseSources((await run(changed)).links, true)).toHaveLength(0);
});
it('retains a separately grounded agenda only on its member action', async () => {
  const xs = doc([one, '完成设备防水抽查报告', '提交月度报表']);
  const anchors = xs.anchors.map((a, i) =>
    i === 1 ? { ...a, agenda: 'item', title: '青岚改造的设备检查', quote: one, agendaTurns: [1] } : a,
  );
  const { links } = await run({ ...xs, anchors });
  expect(links.map((t) => t.agenda)).toEqual([undefined, 'item']);
  expect(chooseSources(links, true)).toHaveLength(1);
  const bad = anchors.map((a) => ({ ...a, agendaTurns: [3] }));
  expect(chooseSources((await run({ ...xs, anchors: bad })).links, true)).toHaveLength(0);
});
it('separates clients and projects, counts a meeting once, and releases only aggregates', async () => {
  const { sourceReport } = await import('../../../experiments/scope/meeting-sources.js');
  const { links } = await run();
  const { links: clients } = await run(doc([client, '东山水务负责收取改造验收报告']), [], async (xs, role) =>
    xs.map(() => (role === 'action-scope' ? 'B' : 'Y')),
  );
  const r = sourceReport(
    ['q', 'extra'],
    [...links, ...clients],
    [],
    [{ meetingId: 'q', scopeId: '0', kind: 'project' }],
    new Set(),
    true,
    (_ids, extra) => ({ covered: extra.length }),
  );
  expect(r.covered).toBe(1);
  expect(r.project.selected.addedHit).toBe(1);
  expect(r.client.selected.addedUnknown).toBe(1);
  expect(JSON.stringify(r)).not.toMatch(/青岚|水务|阀门|mn.commitment/);
});
it('never splits a Unicode code point at either context boundary', async () => {
  const x = doc([one]);
  x.d.text = '📍' + '甲'.repeat(69) + one + '乙'.repeat(69) + '📍';
  let count = 0;
  await run(x, [], async (cases, mode) => {
    for (const input of cases) {
      const context = (input as { 同轮: string }).同轮;
      expect(() => encodeURIComponent(context)).not.toThrow();
      expect(context).toContain(one);
      count++;
    }
    return judge(cases, mode);
  });
  expect(count).toBe(2);
});
