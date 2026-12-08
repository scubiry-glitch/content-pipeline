import { expect } from 'vitest';
import { routingTestDatabase } from './routingTestDatabase.js';
import { importDashboard } from '../../src/modules/content-library/sources/dashboard/import.js';
import { planDashboard } from '../../src/modules/content-library/sources/dashboard/plan.js';

function snapshot(objectiveId: string, krId: string) {
  const route = (id: string, subject: string) => ({
    id,
    lineId: 'preferred-' + id,
    canonicalSubject: subject,
    canonicalConcept: '验收',
    conceptGroup: '交付',
    dimension: '战术',
    goal: '交付验收',
    priority: 1,
    signal: 'high',
    subjectsAny: [subject],
    matchAny: ['验收'],
  });
  const group = (id: string, r: string) => ({
    id,
    title: id,
    description: '',
    objectives: [
      {
        id: id === 'beike' ? objectiveId : 'goal-' + id,
        title: '目标' + id,
        target: '交付',
        krs: [
          { id: id === 'beike' ? krId : 'kr-' + id, title: '关键结果' + id, target: '交付', routeIds: [r] },
        ],
      },
    ],
  });
  return {
    domains: [
      { id: 'beike', name: '甲域', subjects: ['海港'] },
      { id: 'jiangsu', name: '乙域', subjects: ['山城'] },
    ],
    aliases: {},
    overrides: {},
    pins: {},
    pinSources: {},
    lenses: {},
    routes: [route('a', '海港'), route('b', '山城')],
    okr: { groups: [group('beike', 'a'), group('jiangsu-bank', 'b')] },
  };
}
export async function okrCoverageFixture(home: string, objectiveId = 'goal-beike', krId = 'kr-beike') {
  const fixture = await routingTestDatabase([home]);
  try {
    const db = fixture.pool;
    await db.query(`ALTER TABLE workspaces ALTER COLUMN id SET DEFAULT gen_random_uuid(), ADD COLUMN owner_id uuid DEFAULT gen_random_uuid(), ADD COLUMN name text, ADD COLUMN is_shared boolean DEFAULT false;
   CREATE TABLE workspace_members(workspace_id uuid,user_id uuid,role text,PRIMARY KEY(workspace_id,user_id));
   UPDATE workspaces SET slug='default'; INSERT INTO workspace_members SELECT id,owner_id,'owner' FROM workspaces;
   CREATE TABLE mn_scopes(id uuid PRIMARY KEY,workspace_id uuid);
   ALTER TABLE assets ADD COLUMN created_at timestamptz, ADD COLUMN updated_at timestamptz;
   ALTER TABLE v_question_ledger ADD COLUMN source text,ADD COLUMN created_at timestamptz,ADD COLUMN updated_at timestamptz,ADD COLUMN display_state text,ADD COLUMN proposed_relation_count integer`);
    const c = await db.connect();
    try {
      await c.query('BEGIN');
      const plan = planDashboard(snapshot(objectiveId, krId));
      expect((await importDashboard(c, plan)).workspaceCreated).toBe(true);
      expect(await importDashboard(c, plan)).toEqual({
        workspaceCreated: false,
        inserted: { beike: 0, jiangsu: 0 },
      });
      await c.query('COMMIT');
    } catch (error) {
      await c.query('ROLLBACK');
      throw error;
    } finally {
      c.release();
    }
    const bank = (await db.query("SELECT id FROM workspaces WHERE slug='99wiki'")).rows[0].id;
    return { ...fixture, bank };
  } catch (error) {
    await fixture.close();
    throw error;
  }
}
