import { it, expect } from 'vitest';
import {
  indexSubjectCases,
  reviewSubjectCases,
} from '../../../src/modules/meeting-notes/scope/subjectCases.js';
import type {
  BusinessMeeting,
  BusinessScope,
} from '../../../src/modules/meeting-notes/scope/businessScope.js';
type Entry = BusinessMeeting & { workspace: string };
const c: BusinessScope = { name: '蓝岭物流', kind: 'client', status: 'active', id: 'c' };
const alt = { ...c, name: '北峰仓储', id: 'r' };
const x = '冷柜样机运输',
  y = '仓库制冷设备验收';
function source(id: string, task: string, name = c.name): Entry {
  const work = name + '负责' + task;
  return {
    id,
    workspace: 'w',
    family: id,
    when: id,
    nodes: [{ key: 'node' + id, kind: 'mn.decision', sourceText: work, text: work }],
    text: work + '。第' + id + '批货。',
    title: '交接会',
    goals: [task],
    links: new Set(),
  };
}
const a = source('1', x),
  b = source('2', y);
const target = {
  ...source('3', x),
  text: '周五蓝岭物流会安排冷柜样机运输。另请蓝岭物流准备仓库制冷设备验收。',
  nodes: [],
  goals: [],
};
function run(
  docs: Entry[] = [a, b, target],
  first = true,
  cat = [c],
  deny: string[] = [],
  blocked: string[] = [],
) {
  const index = indexSubjectCases('w', docs, cat, new Set(deny), blocked);
  return reviewSubjectCases(index, first).get('3')?.client;
}
it('recovers a participant from two traceable earlier actions even before the new Stage run', () => {
  const r = run();
  expect(r?.accepted).toMatchObject({ scope: 'c', meeting: '3' });
  expect(r?.accepted?.sources.map((t) => t.key).sort()).toEqual(['node1', 'node2']);
  expect(JSON.stringify(r)).not.toMatch(/蓝岭|冷柜/);
  expect(run([target, b, a])).toEqual(r);
});
it('distinguishes a new candidate from an automatic assignment', () => {
  const unnamed = { ...target, text: target.text.replaceAll(c.name, ''), goals: [x, y] };
  expect(run([a, b, unnamed])?.ranked[0]?.scope).toBe('c');
  expect(run([a, b, unnamed])?.accepted).toBeUndefined();
});
it('prevents future, same-time, duplicate or foreign support for an arrival', () => {
  for (const u of [
    { ...b, when: '3' },
    { ...b, when: '4' },
    { ...b, workspace: 'x' },
    { ...b, family: '1' },
    { ...b, text: a.text },
    { ...b, when: '' },
  ])
    expect(run([a, u, target])?.accepted).toBeUndefined();
  expect(run([a, { ...b, when: '4' }, target], false)?.accepted?.scope).toBe('c');
  expect(run([a, b, { ...target, workspace: 'other' }])).toBeUndefined();
});
it('rejects unavailable, withdrawn, comparative, ambiguous or nested evidence', () => {
  for (const excluded of [['1:c'], ['3:c']])
    expect(run(undefined, true, [c], excluded)?.accepted).toBeUndefined();
  for (const d of [
    { ...target, text: target.text + '蓝岭物流退出合作，不再参与。' },
    { ...target, text: '比如' + target.text },
    { ...target, text: target.text.split('。')[0] + '。' + target.text.split('。')[0] },
  ])
    expect(run([a, b, d])?.accepted).toBeUndefined();
  expect(run(undefined, true, [c, { ...alt, aliases: [c.name] }])?.accepted).toBeUndefined();
  expect(run(undefined, true, [{ ...c, status: 'archived' }])?.accepted).toBeUndefined();
  expect(run(undefined, true, [{ ...c, name: '蓝岭' }], [], [c.name])?.accepted).toBeUndefined();
});
it('does not reuse a shared worker, generic vocabulary or the title as evidence', () => {
  for (const d of [
    { ...a, text: '不同事项', title: a.text },
    { ...a, nodes: [{ ...a.nodes[0], sourceText: undefined }] },
    source('1', '推进本次合作工作'),
  ])
    expect(run([d, b, target])?.accepted).toBeUndefined();
});
it('withholds competing direct evidence and never decides a project from delivery alone', () => {
  const mixed = { ...target, text: target.text + target.text.replaceAll(c.name, alt.name) };
  expect(run([a, b, mixed], true, [c, alt], ['3:r'])?.accepted).toBeUndefined();
  const ix = indexSubjectCases('w', [a, b, target], [{ ...c, kind: 'project' }], new Set(), []);
  const r = reviewSubjectCases(ix, true).get('3')?.project;
  expect(r?.ranked[0].scope).toBe('c');
  expect(r?.accepted).toBeUndefined();
});
it('requires two separate statements for distinct business objects', () => {
  const repeated = { ...target, text: '蓝岭物流负责冷柜样机运输和仓库制冷设备验收。蓝岭物流也会出席会议。' };
  expect(run([a, b, repeated])?.accepted).toBeUndefined();
});

it('only adds uncovered records and counts reference disagreements after selection', async () => {
  const { goalReport } = await import('../../../scripts/knowledge/meeting-goals.js');
  const { businessReport } = await import('../../../scripts/knowledge/meeting-report.js');
  const refs = [{ meetingId: '3', scopeId: 'r', kind: 'client', boundAt: '4' }];
  const report = businessReport([target], [c, alt], refs, [], new Map(), new Map(), () => []);
  const evidence = run()!.accepted!;
  const base = goalReport(
    [target],
    [c, alt],
    new Set(),
    [],
    [],
    new Map(),
    true,
    report,
    [],
    refs,
    [],
    [],
    [evidence],
  );
  expect(base.reviewed(['3'])).toMatchObject({ covered: 1, clientOther: 1, clientMatch: 0 });
  expect(base.combined(['3']).covered).toBe(0);
  const bound = goalReport(
    [target],
    [c, alt],
    new Set(),
    [{ meeting: '3', scope: 'r' }],
    [],
    new Map(),
    true,
    report,
    [],
    refs,
    [],
    [],
    [evidence],
  );
  expect(bound.reviewed(['3'])).toMatchObject({ covered: 1, clientOther: 0, clientMatch: 1 });
});

it('references original statement positions before removing duplicate transcript lines', () => {
  const text = '说明。说明。' + target.text;
  const selected = run([a, b, { ...target, text }])?.accepted;
  expect(selected?.sources.map((s) => s.statement).sort()).toEqual([2, 3]);
});
