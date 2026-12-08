import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import {
  createEntry,
  mergeEntries,
  undoMerge,
  setRegistrySubjectDomain,
  registryGraphCatalog,
} from '../../../src/kernel/registry/index.js';
import { readSubjectAssignments } from '../../../src/modules/content-library/storylines/subjectAssignments.js';

it('参照校验、无绕过权限的连接、合并与撤销均约束人工归属', async () => {
  const ws = randomUUID(),
    other = randomUUID();
  const fixture = await routingTestDatabase([ws, other]);
  const db = await fixture.pool.connect();
  try {
    await db.query('BEGIN');
    await db.query(readFileSync('src/db/migrations/051-registry-subject-domain.sql', 'utf8'));
    await db.query(
      readFileSync('src/modules/content-library/migrations/025-graph-subject-assignments.sql', 'utf8'),
    );
    const subject = (w: string, name: string) =>
      createEntry(db, w, { name, kind: 'entity', role: 'subject', state: 'confirmed' });
    const domain = (name: string) =>
      createEntry(db, ws, { name, kind: 'axis', axis: 'knowledge', role: 'domain', state: 'confirmed' });
    const s = await subject(ws, '旧主体'),
      t = await subject(ws, '新主体'),
      foreign = await subject(other, '外部主体');
    const d = await domain('旧域'),
      next = await domain('新域');
    const scope = randomUUID();
    await db.query('CREATE TABLE mn_scopes(id uuid PRIMARY KEY,workspace_id uuid)');
    await db.query('INSERT INTO mn_scopes VALUES ($1,$2)', [scope, other]);
    const put = (w: string, id: string, key = 'line') =>
      db.query(
        'INSERT INTO content_storyline_subject_assignments(workspace_id,line_key,subject_id) VALUES ($1,$2,$3)',
        [w, key, id],
      );
    const reject = async (run: () => Promise<unknown>, code: string) => {
      await db.query('SAVEPOINT rejected');
      await expect(run()).rejects.toMatchObject({ code });
      await db.query('ROLLBACK TO SAVEPOINT rejected');
    };
    await put(ws, s.id);
    await put(other, foreign.id);
    await reject(() => put(ws, s.id), '23505');
    await reject(() => put(ws, foreign.id, 'extra'), '23514');
    await reject(() => put(ws, d.id, 'extra'), '23514');
    await reject(
      () =>
        db.query('INSERT INTO content_storyline_subject_assignments VALUES ($1,$2,$3,$4)', [
          ws,
          scope,
          'extra',
          s.id,
        ]),
      '23514',
    );

    await reject(
      () => db.query('UPDATE kernel_registry_entries SET domain_id=$2 WHERE id=$1', [s.id, foreign.id]),
      '23514',
    );
    await setRegistrySubjectDomain(db, ws, s.id, d.id);
    const dm = await mergeEntries(db, ws, d.id, next.id);
    expect((await registryGraphCatalog(db, ws)).find((x) => x.id === s.id)?.domainId).toBe(next.id);
    await undoMerge(db, ws, dm.id);
    expect((await registryGraphCatalog(db, ws)).find((x) => x.id === s.id)?.domainId).toBe(d.id);
    const sm = await mergeEntries(db, ws, s.id, t.id);
    expect((await readSubjectAssignments(db, ws, null)).get('line')).toBe(t.id);
    await undoMerge(db, ws, sm.id);
    expect((await readSubjectAssignments(db, ws, null)).get('line')).toBe(s.id);
    const role = 'graph_test_' + randomUUID().replaceAll('-', '');
    await db.query('CREATE ROLE ' + role + ' NOLOGIN NOSUPERUSER NOBYPASSRLS');
    await db.query('GRANT USAGE ON SCHEMA ' + fixture.schema + ' TO ' + role);
    await db.query('GRANT SELECT ON _shared_workspace_ids TO ' + role);
    await db.query(
      'GRANT SELECT,INSERT,UPDATE ON kernel_registry_entries,content_storyline_subject_assignments TO ' + role,
    );
    await db.query('SET LOCAL ROLE ' + role);
    for (const id of [ws, other, '']) {
      await db.query("SELECT set_config('app.workspace_id',$1,true)", [id]);
      expect((await db.query('SELECT workspace_id FROM content_storyline_subject_assignments')).rows).toEqual(
        id ? [{ workspace_id: id }] : [],
      );
    }
    await db.query("SELECT set_config('app.workspace_id',$1,true)", [ws]);
    // The subject trigger runs before WITH CHECK. RLS hides the destination workspace registry rows from it.
    await reject(() => put(other, foreign.id, 'forbidden'), '23514');
    expect(
      (
        await db.query(
          "UPDATE content_storyline_subject_assignments SET line_key='foreign' WHERE workspace_id=$1",
          [other],
        )
      ).rowCount,
    ).toBe(0);
    expect(
      (
        await db.query(
          "SELECT relrowsecurity AND relforcerowsecurity AS guarded FROM pg_class WHERE oid='content_storyline_subject_assignments'::regclass",
        )
      ).rows[0].guarded,
    ).toBe(true);
    expect(
      (await db.query('UPDATE kernel_registry_entries SET domain_id=$1 WHERE id=$2', [d.id, foreign.id]))
        .rowCount,
    ).toBe(0);
    await put(ws, t.id, 'mine');
  } finally {
    await db.query('ROLLBACK');
    db.release();
    await fixture.close();
  }
});
