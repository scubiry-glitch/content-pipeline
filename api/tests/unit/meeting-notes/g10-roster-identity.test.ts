import { expect, it } from 'vitest';
import { listPeopleRoster } from '../../../src/modules/meeting-notes/review/peopleRosterService.js';
import { subjectDirectory } from '../../../src/modules/meeting-notes/scope/subjectHistory.js';

it('花名册和主体使用同一人物引用，桥接到知识实体不构成图谱确权，项目不会因同 ID 串人', async () => {
  const person = {
    id: 'p',
    workspace_id: 'w',
    canonical_name: '林一',
    aliases: ['小林'],
    content_entity_id: 'ce',
    person_kind: 'person',
  };
  const db = {
    query: async (sql: string) => ({
      rows: sql.includes('WITH matches')
        ? [{ total: 1, items: [{ id: 'p', name: '林一', aliases: ['小林'] }] }]
        : [person],
    }),
  };
  const roster = await listPeopleRoster(db, { workspaceId: 'w' });
  const list = (kind: 'person' | 'project') =>
    subjectDirectory(db, 'w', { kind, q: '', limit: 5, offset: 0 });
  const identity = (await list('person')).items[0].identity;
  expect(identity).toMatchObject({
    workspaceId: 'w',
    kind: 'person',
    origin: 'roster',
    id: 'p',
    resolution: 'local',
  });
  expect(roster.items[0].identity).toEqual(identity);
  expect((await list('project')).items[0].identity).toMatchObject({ origin: 'scope', kind: 'project' });
});

it('仅同工作区显式键能串联图谱，名称仅供复核，两个别名冲突不能自动挑一个', async () => {
  const { sourceProjection } = await import('../../../src/kernel/registry/identity.js');
  const project = await sourceProjection(
    {
      query: async (sql, params) => {
        expect(params).toEqual(['w']);
        expect(sql).toContain('old.workspace_id=$1');
        return {
          rows: [
            { id: 'g1', alias: '老林', name: '林一', external_key: 'roster:person:p1' },
            { id: 'g2', alias: '小林', name: '林二' },
            { id: 'g3', alias: '小林', name: '林三' },
          ],
        };
      },
    },
    'w',
  );
  expect(project('person', 'p1', '已改名', []).graph).toEqual({ resolution: 'confirmed', ids: ['g1'] });
  expect(project('project', 'p1', '已改名', []).graph).toBeUndefined();
  expect(project('person', 'p2', '老林', []).graph).toEqual({ resolution: 'candidate', ids: ['g1'] });
  expect(project('person', 'p3', '小林', []).graph?.resolution).toBe('ambiguous');
  expect(project('person', 'p3', '林一', ['林三']).graph?.resolution).toBe('ambiguous');
});

it('共享花名册不能借用当前工作区的图谱身份', async () => {
  const db = {
    query: async () => ({ rows: [{ id: 'p', workspace_id: 'shared', canonical_name: '林一', aliases: [] }] }),
  };
  expect((await listPeopleRoster(db, { workspaceId: 'w' })).items[0].identity).toBeUndefined();
});
