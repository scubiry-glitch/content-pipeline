import { it, expect } from 'vitest';
import { goalContinuity } from '../../../src/modules/meeting-notes/scope/goalContinuity.js';
import type {
  BusinessScope,
  BusinessMeeting,
} from '../../../src/modules/meeting-notes/scope/businessScope.js';

const party: BusinessScope = { kind: 'client', id: 'c', name: '蓝岭物流', status: 'active' };
const project: BusinessScope = {
  kind: 'project',
  id: 'p',
  name: '东湖工程',
  aliases: ['东湖'],
  status: 'active',
};
const subject = '蓝岭物流';
const task = '冷柜样机检测与仓库制冷设备验收';
type Entry = BusinessMeeting & { workspace: string };
function entry(id: string, job = task, name = subject): Entry {
  const text = name + '负责' + job;
  return {
    workspace: 'w',
    id,
    family: id,
    when: id,
    title: '周会',
    goals: [job],
    text: text + '。第' + id + '轮周五与' + name + '对接现场施工。',
    links: new Set(),
    nodes: [{ kind: 'mn.commitment', key: 'a' + id, actor: 'u', sourceText: text, text }],
  };
}
const a = entry('01'),
  b = entry('02');
function run(
  docs = [a, b],
  first = true,
  scopes = [party],
  deny: string[] = [],
  protectedNames: string[] = [],
  ranks = new Map<string, string>(),
) {
  return goalContinuity('w', docs, scopes, new Set(deny), protectedNames, ranks, first);
}
it('matches a current objective to a named action, retaining node references only', () => {
  const rows = run();
  expect(rows).toMatchObject([{ meeting: '02', scope: 'c', prior: '01', from: 'a02', to: 'a01' }]);
  expect(JSON.stringify(rows)).not.toMatch(/蓝岭|冷柜/);
  expect(run([b, a])).toEqual(rows);
});
it('backfill can look forward but first arrival cannot use a same-time or later source', () => {
  expect(run([a, b], false)).toHaveLength(2);
  expect(run([a, { ...b, when: a.when }])).toEqual([]);
  expect(run([a, { ...b, when: '' }])).toEqual([]);
});
it('never learns from copies, indirect predictions, or an invisible workspace', () => {
  for (const second of [
    { ...b, family: a.family },
    { ...b, workspace: 'z' },
    { ...b, text: a.text },
    { ...b, nodes: [] },
  ]) {
    expect(run([a, second], false)).toEqual([]);
  }
});
it('does not infer a shared project from one actor doing different jobs or one broad topic', () => {
  expect(run([a, entry('02', '园区停车场收费标准')])).toEqual([]);
  expect(run([a, entry('02', '仓库员工薪资')])).toEqual([]);
  expect(run([a, { ...b, goals: ['办公场所租赁'] }])).toEqual([]);
});
it('rejects an ambiguous, inactive or excluded participant on either side', () => {
  for (const deny of [['01:c'], ['02:c']]) expect(run([a, b], false, [party], deny)).toEqual([]);
  for (const catalog of [[{ ...party, status: 'archived' }], [party, { ...project, aliases: [subject] }]])
    expect(run([a, b], true, catalog)).toEqual([]);
  expect(run([a, b], true, [party], [], [subject])).toEqual([]);
  expect(
    run([a, b], true, [
      { ...party, name: '蓝岭' },
      { ...project, name: subject },
    ]),
  ).toEqual([]);
});
it('checks both transcripts, usable statements and withdrawals', () => {
  for (const row of [
    { ...b, text: '其他内容' },
    { ...b, text: b.text + '蓝岭物流不参与本次验收。' },
    { ...b, nodes: b.nodes.map((t) => ({ ...t, sourceText: undefined })) },
    { ...b, text: subject + '明天到了。' + subject + '也要去会议室。' },
  ])
    expect(run([a, row])).toEqual([]);
});
it('does not break a tie by ignoring a denied competitor', () => {
  const rival = { ...party, id: 'b', name: '北峰快运' };
  const mix = (m: Entry) => ({
    ...m,
    text: m.text + m.text.replaceAll(subject, rival.name),
    nodes: [...m.nodes, ...entry(m.id, task, rival.name).nodes],
  });
  expect(run([mix(a), mix(b)], true, [party, rival], ['02:b'])).toEqual([]);
});
it('requires canonical project title and semantic agreement, even when the same person is responsible', () => {
  const x = entry('01', task, project.name),
    y = entry('02', task, project.name);
  const ranks = new Map([
    ['01', 'p'],
    ['02', 'p'],
  ]);
  expect(run([x, y], true, [project], [], [], ranks)).toEqual([]);
  const named = { ...y, title: '东湖工程复核' };
  expect(run([x, named], true, [project])).toEqual([]);
  expect(run([x, named], true, [project], [], [], ranks)).toMatchObject([{ scope: 'p', meeting: '02' }]);
  expect(run([x, { ...named, title: '东湖复核' }], true, [project], [], [], ranks)).toEqual([]);
});

it('separates references from selection and counts silent references in the remaining gap', async () => {
  const { goalReport } = await import('../../../scripts/knowledge/meeting-goals.js');
  const { businessReport } = await import('../../../scripts/knowledge/meeting-report.js');
  const silent = entry('03', '仓储核价', '东岭新厂');
  const docs = [a, b, silent];
  const refs = [{ meetingId: '03', scopeId: party.id, kind: 'client', boundAt: '04' }];
  const report = businessReport(docs, [party], refs, [], new Map(), new Map(), () => []);
  const out = goalReport(docs, [party], new Set(), [], [], new Map(), true, report, run(), refs, [], []);
  expect(out.score(['01', '02', '03'])).toMatchObject({ covered: 1, clientUnknown: 1 });
  expect(out.stats.remaining).toMatchObject({ count: 2, absent: 1, noReference: 1 });
  expect(out.stats.newlyCovered).toBe(1);
  expect(JSON.stringify(out.stats)).not.toMatch(/蓝岭|冷柜|新厂/);
});
