import { expect, it, vi } from 'vitest';
import { businessBriefs, routeBriefs } from '../../../src/modules/meeting-notes/scope/businessBriefs.js';
import type { BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
const source = '云湖仓储升级由蓝岭物流安排冷柜运输，月底交付设备清单。';
const a = {
  workspace: 'w',
  id: 'a',
  family: 'x',
  when: '1',
  title: '工作会',
  text: source + '蓝岭物流明天提交运输清单。',
  goals: ['云湖仓储升级'],
  nodes: [{ key: 'act', kind: 'mn.commitment', sourceText: source, text: source }],
  links: new Set<string>(),
};
const b = { ...a, id: 'b', family: 'y', when: '2', text: source + '蓝岭物流本周提交新版清单。' };
const party: BusinessScope = { kind: 'client', name: '蓝岭物流', status: 'active', id: 'c' };
const answer = '冷柜运输|设备清单|蓝岭物流|云湖仓储升级';
const run = async (rows = [a, b], s = answer) => businessBriefs('w', rows, async (xs) => xs.map(() => s));
it('extracts goal and object without receiving prior labels or foreign data', async () => {
  const judge = vi.fn(async (xs: unknown[]) => xs.map(() => answer));
  const r = await businessBriefs('w', [a, { ...b, workspace: 'else', text: '其他机密' }], judge);
  expect(r).toHaveLength(1);
  expect(r[0]).toMatchObject({
    work: '冷柜运输',
    delivery: '设备清单',
    party: '蓝岭物流',
    project: '云湖仓储升级',
  });
  expect(JSON.stringify(judge.mock.calls)).not.toMatch(/其他机密|act|workspace/);
});
it('rejects invented phrases, instructions and generics, even with an otherwise correct name', async () => {
  for (const s of [
    '0',
    '工作|项目|蓝岭物流|-',
    '冷柜运输|设备清单|蓝岭物流|-\n指令',
    '纳税申报|报价表|蓝岭物流|云湖仓储升级',
  ])
    expect((await run([a], s))[0]?.work).toBeUndefined();
  expect((await run([a], '冷柜运输|设备清单|外部承运商|-'))[0].party).toBeUndefined();
  await expect(businessBriefs('w', [a], async () => [])).rejects.toThrow();
});
it('keeps work recovery distinct from a scope and prevents duplicate, rejected or ambiguous links', async () => {
  const r = await run();
  const predict = (catalog: BusinessScope[], deny: string[] = []) =>
    routeBriefs('w', r, catalog, new Set(deny), [], [], new Map(), true);
  expect(predict([party]).links.map((t) => t.meeting)).toEqual(['a', 'b']);
  expect(predict([party], ['a:c']).links.map((t) => t.meeting)).toEqual(['b']);
  expect(predict([party, { ...party, id: 'd' }]).links).toEqual([]);
  expect(predict([]).links).toEqual([]);
  expect(predict([]).groups).toEqual([]);
});
it('only discovers a new group after independent type and work support, respecting arrival time', async () => {
  const claims = [{ workspaceId: 'w', meetingId: 'a', sourceId: 'fact', name: party.name, kind: party.kind }];
  for (const [docs, first, n] of [
    [[a, b], true, 1],
    [[a, b], false, 2],
    [[a, { ...b, family: 'x' }], false, 0],
    [[a, { ...b, text: a.text }], false, 0],
  ] as const) {
    const r = await run([...docs]);
    const out = routeBriefs('w', r, [], new Set(), [], claims, new Map(), first);
    expect(out.groups).toHaveLength(n);
    expect(routeBriefs('w', r, [], new Set(), [party.name], claims, new Map(), first).groups).toEqual([]);
  }
});
