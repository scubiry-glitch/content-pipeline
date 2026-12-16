import { expect, it } from 'vitest';
import { planTags } from '../../../src/modules/meeting-notes/scope/autoScope.js';
import { developSubjects } from '../../../src/modules/meeting-notes/scope/subjectGrowth.js';
const m = (id: string, title = '星港项目', text = '合作方：青屿社、远山集团') => ({
  id,
  title,
  text,
  names: [],
  date: null,
});
it('有独立证据才新建，回标首场，项目唯一，相关方可多选', () => {
  const ms = [m('a'), m('b')];
  expect(planTags([ms[0], ms[0]], [], [])).toEqual([]);
  const tags = planTags(ms, developSubjects('w', ms, []), []);
  expect(tags).toHaveLength(3);
  expect(tags.map((t) => t.name).sort()).toEqual(['星港项目', '青屿社', '远山集团'].sort());
  expect(tags.every((t) => t.meetings.join() === 'a,b')).toBe(true);
});
it('单次明确命中已有项目可生效，歧义、否定、已归档和同名均不自动选', () => {
  const s = { id: 'p', kind: 'project' as const, name: '星港项目', status: 'active' };
  const ms = [m('a'), m('b', '星港项目', '项目：海湾项目'), m('c', '仅提及星港项目')];
  expect(planTags(ms, [], [s])).toMatchObject([{ id: 'p', meetings: ['a'] }]);
  expect(planTags(ms, [], [s, { ...s, id: 'z' }])).toEqual([]);
  expect(planTags(ms, [], [{ ...s, status: 'archived' }])).toEqual([]);
});
