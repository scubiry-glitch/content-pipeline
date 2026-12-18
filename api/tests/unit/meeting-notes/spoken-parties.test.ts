import { it, expect, vi } from 'vitest';
import { spokenParties } from '../../../src/modules/meeting-notes/scope/spokenParties.js';
import type {
  BusinessMeeting,
  BusinessScope,
} from '../../../src/modules/meeting-notes/scope/businessScope.js';

const party: BusinessScope = { id: 'c', name: '蓝岭物流', kind: 'client', status: 'active' };
const rival = { ...party, id: 'r', name: '方舟物流' };
const a = '今天蓝岭物流确认负责运送冷柜样机。';
const b = '明天蓝岭物流安排冷柜样机装车。';
const m: BusinessMeeting & { workspace: string } = {
  id: 'm',
  workspace: 'w',
  when: '01',
  text: a + '\n\n' + b,
  title: '交接',
  goals: [],
  nodes: [],
  links: new Set(),
};
function run(
  input = [m],
  answer = 'A|1|冷柜样机',
  catalog = [party],
  deny: string[] = [],
  protectedNames: string[] = [],
) {
  const judge = vi.fn(async (cases: unknown[]) => cases.map(() => answer));
  return { judge, result: spokenParties('w', input, catalog, new Set(deny), protectedNames, judge) };
}
it('requires two distinct original statements and returns only source locations without asserting the direction of work', async () => {
  const { judge, result } = run();
  const { links } = await result;
  expect(links).toMatchObject([{ meeting: 'm', scope: 'c', turn: 1, statement: 1 }]);
  expect(links[0]).not.toHaveProperty('role');
  expect(JSON.stringify(links)).not.toMatch(/蓝岭|冷柜/);
  const data = JSON.stringify(judge.mock.calls);
  expect(data).toContain('冷柜样机');
  expect(data).not.toContain('交接');
  expect(data).not.toContain('"m"');
});
it('offers no duplicated statements, bare headings or empty bodies to a model', async () => {
  const { judge, result } = run(
    [a, a + a, '', '标题。标题。', m.title + '。' + a].map((text, i) => ({ ...m, id: String(i), text })),
  );
  expect((await result).links).toEqual([]);
  expect(judge).not.toHaveBeenCalled();
});
it('rejects hallucinated objects, invalid references, generic phrases, identity echoes and malformed answers', async () => {
  for (const answer of [
    'A|9|冷柜样机',
    'B|1|发票',
    'A|1|蓝岭物流',
    'A|1|负责',
    'A|1|冷柜样机\n说明',
    'C|1|冷柜样机',
    '0',
    'B|1|装车',
  ])
    expect((await run([m], answer).result).links).toEqual([]);
});
it('does not expose rejected, hidden by the caller, wrong workspace or ambiguous subjects', async () => {
  for (const trial of [
    run([{ ...m, workspace: 'foreign' }]),
    run([{ ...m, when: '' }]),
    run([m], undefined, [party], ['m:c']),
    run([m], undefined, [party], [], [party.name]),
    run([m], undefined, [{ ...party, status: 'archived' }]),
    run([m], undefined, [party, { ...rival, aliases: [party.name] }]),
    run([m], undefined, [
      { ...party, name: '蓝岭' },
      { ...rival, kind: 'project', name: party.name },
    ]),
  ]) {
    expect((await trial.result).links).toEqual([]);
    expect(trial.judge).not.toHaveBeenCalled();
  }
});
it('rejects comparison and withdrawn cooperation even if the judge says yes', async () => {
  for (const text of [
    '举例说' + a + '例如' + b,
    a + b + '蓝岭物流不参与本次运输。',
    '参考蓝岭物流的冷柜样机。' + b,
  ])
    expect((await run([{ ...m, text }]).result).links).toEqual([]);
});
it('does not break a substantive tie by stable ID, catalog order or an excluded alternative', async () => {
  const mixed = { ...m, text: m.text + '\n\n' + m.text.replaceAll(party.name, rival.name) };
  for (const scopes of [
    [party, rival],
    [rival, party],
  ])
    expect((await run([mixed], undefined, scopes).result).links).toEqual([]);
});
it('accepts an authenticated alias without inferring a permanent role', async () => {
  const org = { ...party, name: '蓝岭供应链集团', aliases: [party.name] };
  const sample = { ...m, text: '周三向蓝岭物流交付冷柜样机。\n\n另外给蓝岭物流发冷柜样机清单。' };
  expect((await run([sample], 'B|1|冷柜样机', [org]).result).links[0]?.scope).toBe('c');
});
it('does not extract short aliases from protected names or from the wrong part of a long sentence', async () => {
  const short = { ...party, name: '蓝岭' };
  const expanded = { ...rival, kind: 'project' as const, name: party.name };
  expect((await run([m], undefined, [short], [], [party.name]).result).links).toEqual([]);
  const text =
    '蓝岭物流负责冷柜样机' + '并整理会议材料'.repeat(20) + '蓝岭负责翻译文本。明天蓝岭递交法语文本。';
  const trial = run([{ ...m, text }], undefined, [short, expanded]);
  expect((await trial.result).links).toEqual([]);
  expect(JSON.stringify(trial.judge.mock.calls)).not.toContain('冷柜样机');
});
it('fails closed on a misaligned model batch', async () => {
  await expect(spokenParties('w', [m], [party], new Set(), [], async () => [])).rejects.toThrow();
});
it('keeps the baseline intact, adds only missing clients and scores unverified records after prediction', async () => {
  const { speechReport } = await import('../../../scripts/knowledge/meeting-speech.js');
  const { businessReport } = await import('../../../scripts/knowledge/meeting-report.js');
  const docs = [m, { ...m, id: 'b' }, { ...m, id: 'd' }];
  const refs = [{ kind: 'client', scopeId: party.id, meetingId: 'b', boundAt: '02' }];
  const report = businessReport(docs, [party, rival], refs, [], new Map(), new Map(), () => []);
  const evidence = (await run().result).links[0];
  const out = speechReport(
    docs,
    [rival, party],
    new Set(),
    [{ meeting: 'm', scope: 'r' }],
    [],
    new Map(),
    true,
    report,
    docs.map((t) => ({ ...evidence, meeting: t.id, corroboratedTerm: t.id === 'b' })),
    new Set(['b']),
  );
  const result = out.score(['m', 'b', 'd'], false);
  expect(result).toMatchObject({ covered: 3, clientMatch: 1, clientUnknown: 2 });
  expect(out.score(['m', 'b', 'd'], true).covered).toBe(2);
  expect(out.stats.noReference).toMatchObject({ before: 1, after: 2 });
  expect(out.stats.noAction).toMatchObject({ before: 1, after: 3 });
  expect(out.score(['m'], false).clientUnknown).toBe(1);
});
it('keeps Stage ordinals and excludes hidden comments, including an unfinished tail', async () => {
  const note = '<!--仅为备注-->';
  const text = [note, a, b, '<!--蓝岭物流确认派出冷柜样机备用车辆。'].join('\n\n');
  const { judge, result } = run([{ ...m, text }]);
  expect((await result).links).toMatchObject([{ turn: 2, otherTurn: 3 }]);
  expect(JSON.stringify(judge.mock.calls)).not.toContain('备用车辆');
  expect(
    (await run([{ ...m, text: '今天蓝岭' + note + '物流确认运送冷柜样机。' + b }]).result).links,
  ).toEqual([]);
});
it('only uses the recording for positive evidence while retaining vetoes outside it', async () => {
  const transcript = (summary: string, speech: string) =>
    [
      'Get达人',
      '📑 智能总结',
      summary,
      '原文',
      '🟢 说话人1 [00:00:01] ' + speech,
      '🟣 说话人2 [00:00:02] ' + b,
    ].join('\n\n');
  for (const text of [transcript(a, '确认交货时间。'), transcript('蓝岭物流不参与本次运输。', a)]) {
    const { judge, result } = run([{ ...m, text }]);
    expect((await result).links).toEqual([]);
    expect(judge).not.toHaveBeenCalled();
  }
  const { judge, result } = run([{ ...m, text: transcript('明天蓝岭物流派出备用车辆。', a) }]);
  expect((await result).links).toHaveLength(1);
  expect(JSON.stringify(judge.mock.calls)).not.toContain('备用车辆');
});
