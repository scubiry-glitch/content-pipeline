import { it, expect } from 'vitest';
import { developSubjects, type MeetingClue } from '../../../src/modules/meeting-notes/scope/subjectGrowth.js';
const first: MeetingClue = {
  id: 'm1',
  date: '2026-01-01',
  title: '星港项目',
  text: '青屿社（简称青社）作为意向方',
  names: [{ kind: 'client', name: '青屿社' }],
};
const next: MeetingClue = { id: 'm2', date: '2026-01-02', title: '星港项目', text: '青社成为执行方', names: [] };
it('按独立来源生长，别名续接与角色沿革可追溯，撤回后不残留', () => {
  expect(developSubjects('w', [first, first], [])).toEqual([]);
  const profiles = developSubjects('w', [next, first, next], []);
  expect(profiles).toHaveLength(1);
  expect(profiles[0]).toMatchObject({
    name: '青屿社',
    aliases: ['青社'],
    history: [
      { meetingId: 'm1', date: first.date, role: '意向方', projects: ['星港项目'] },
      { meetingId: 'm2', date: next.date, role: '执行方', projects: ['星港项目'] },
    ],
  });
  expect(developSubjects('w', [first, next], [])).toEqual(profiles);
  expect(developSubjects('w', [next], [])).toEqual([]);
  expect(developSubjects('other', [first, next], [])[0].id).not.toEqual(profiles[0].id);
});
it('同简称两家不串线，否决优先，已登记主体沿用原 ID', () => {
  const other = {
    ...first,
    id: 'm3',
    text: '青谷社（简称青社）',
    names: [{ kind: 'client' as const, name: '青谷社' }],
  };
  expect(developSubjects('w', [first, next, other], [])).toEqual([]);
  expect(
    developSubjects('w', [first, next], [{ id: 'a', name: '青屿社', state: 'rejected', aliases: [] }]),
  ).toEqual([]);
  expect(
    developSubjects('w', [next], [{ id: 'a', name: '青屿社', state: 'confirmed', aliases: ['青社'] }])[0].id,
  ).toBe('a');
});
it('没有模型抽取也能使用明确机构和项目字段，不把仅提及者列为参与者', () => {
  const a = { ...first, names: [], text: '合作方：远山集团。仅提及青屿社。' };
  const b = { ...next, text: '合作方：远山集团。仅提及青屿社。' };
  expect(developSubjects('w', [a, b], []).map((s) => s.name)).toEqual(['远山集团']);
});
