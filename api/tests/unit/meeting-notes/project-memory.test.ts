import { it, expect } from 'vitest';
import { planTags } from '../../../src/modules/meeting-notes/scope/autoScope.js';
import { projectMemory } from '../../../src/modules/meeting-notes/scope/projectMemory.js';

const scopes = [{ id: 's', kind: 'project' as const, name: '配送', description: '海岛、冷链', status: 'active' }];
const sample = (id: string, day: string, title: string) => ({
  id,
  date: '2026-01-' + day,
  title,
  names: [],
  text: title + '。冷链设备适合配送。' + (day === '01' ? '首批配送使用冷链。' : '明日配送将使用冷链。'),
});
const a = sample('a', '01', '冷链建设'),
  b = sample('b', '02', '冷链验收'),
  c = sample('c', '03', '冷链复盘');
const history = [a, b].map((m) => ({ meetingId: m.id, scopeId: 's' }));
it('从两个独立日期积累业务词，保留来源，只有新会议可补接', () => {
  const lookup = projectMemory([a, b, c], history, scopes);
  expect(lookup(c)).toMatchObject({ id: 's', strong: true, sources: ['a', 'b'] });
  expect(lookup(a)).toBeUndefined();
  expect(planTags([a, b, c], [], scopes, history)).toMatchObject([{ id: 's', meetings: ['c'] }]);
});
it('同日、相同标题或重复投递不充当第二次确认，未来会议不参与', () => {
  for (const other of [
    { ...b, text: a.text.replace(a.title, b.title) },
    { ...b, date: a.date },
    { ...b, title: a.title },
    { ...b, date: c.date },
    { ...b, date: '2026-01-04' },
  ]) {
    expect(projectMemory([a, other, c], [...history, ...history], scopes)(c)).toMatchObject({ strong: false });
  }
});
it('拒绝否定、跨项目竞争、缺失正文和显式冲突', () => {
  for (const x of [
    { ...c, text: c.text + '不涉及配送。' },
    { ...c, text: '' },
    { ...c, title: '不涉及冷链' },
  ]) {
    expect(planTags([a, b, x], [], scopes, history)).toEqual([]);
  }
  const other = { ...scopes[0], id: 'q', name: '运输' };
  expect(planTags([a, b, c], [], [...scopes, other], [...history, { meetingId: 'b', scopeId: 'q' }])).toEqual([]);
  expect(planTags([a, b, { ...c, text: c.text + '项目：远洋项目' }], [], scopes, history)).toEqual([]);
});
it('项目说明未维护时，从多个既有会议标题学习业务对象，不从未来标题借词', () => {
  const bare = [{ ...scopes[0], description: null }];
  const rows = [a, b, c].map((m) => ({
    ...m,
    title: m.title.replace('冷链', '港口'),
    text: m.text.replaceAll('冷链', '港口'),
  }));
  expect(planTags(rows, [], bare, history)).toMatchObject([{ id: 's', meetings: ['c'] }]);
  expect(planTags([rows[0], { ...rows[1], date: '2026-01-05' }, rows[2]], [], bare, history)).toEqual([]);
});
