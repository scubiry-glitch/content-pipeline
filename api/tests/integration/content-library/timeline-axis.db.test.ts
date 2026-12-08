import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { createEntry } from '../../../src/kernel/registry/index.js';
import { prepareSubjectCausality } from '../../../src/modules/content-library/storylines/subjectCausality.js';
import { runContentModelJob } from '../../../src/modules/content-library/model/jobs.js';
import { loadKnowledgeProjection } from '../../../src/modules/content-library/views/projection.js';
import { timelineAxis } from '../../../src/modules/content-library/views/timeline.js';
import { routeKey } from '../../../src/modules/content-library/storylines/ruleRouting.js';
const fake = vi.hoisted(() => ({ run: vi.fn(), complete: vi.fn() }));
vi.mock('../../../src/modules/content-library/model/provider.js', () => ({
  routerLlm: { complete: fake.complete, completeWithSystem: fake.run },
  contentModelRouteIdentity: () => ['fixture', 'fixture'],
}));
it('泳道读取当前证据的跨线交接和已缓存机制；隐藏参与计算的成员后撤回机制，回读不消耗模型额度', async () => {
  const ws = randomUUID(),
    scope = randomUUID(),
    fixture = await routingTestDatabase([ws]);
  const db = fixture.pool;
  try {
    await db.query(readFileSync('src/modules/content-library/migrations/023-model-jobs.sql', 'utf8'));
    await db.query(`CREATE TABLE mn_scopes(id uuid PRIMARY KEY,workspace_id uuid);
      ALTER TABLE assets ADD COLUMN updated_at timestamptz,ADD COLUMN created_at timestamptz;
      ALTER TABLE v_question_ledger ADD COLUMN source text,ADD COLUMN updated_at timestamptz,ADD COLUMN created_at timestamptz,ADD COLUMN display_state text,ADD COLUMN proposed_relation_count integer;
      CREATE VIEW v_decision_lineage AS SELECT NULL::uuid id,NULL::uuid workspace_id,NULL::text title,NULL::text rationale WHERE false`);
    await db.query('INSERT INTO mn_scopes VALUES ($1,$2)', [scope, ws]);
    await db.query("UPDATE workspaces SET slug='axis',settings=$2 WHERE id=$1", [
      ws,
      { contentLibraryModelJobs: { causality: { enabled: true, dailyLimit: 1 } } },
    ]);
    const subject = await createEntry(db, ws, {
      kind: 'entity',
      role: 'subject',
      name: '试点团队',
      state: 'confirmed',
    });
    for (let i = 1; i <= 3; i++) {
      const name = '第' + i + '段',
        topic = await createEntry(db, ws, { kind: 'topic', name, state: 'confirmed' });
      await db.query("INSERT INTO content_dashboard_config VALUES ($1,'route',$2,$3,$4,$5)", [
        ws,
        'phase' + i,
        { signal: 'high', subjectsAny: ['试点团队'], matchAny: [name] },
        topic.id,
        subject.id,
      ]);
      for (let j = 1; j <= 2; j++) {
        const id = i + '-' + j;
        await db.query(
          "INSERT INTO assets(workspace_id,id,title,confidentiality,source_kind,metadata) VALUES ($1,$2,$3,'public','document',$4)",
          [
            ws,
            id,
            '试点团队 ' + name + ' ' + j,
            { scopeId: scope, archive: { documentDate: '2026-0' + i + '-0' + j } },
          ],
        );
        await db.query("INSERT INTO content_document_candidates VALUES ($1,$2,'cited')", [ws, id]);
      }
    }
    await fixture.runCli('axis', '--scope', scope, '--apply', '--full');
    const basis = await prepareSubjectCausality(db, ws, subject.id, scope);
    const lines = (await db.query('SELECT topic_key,id FROM content_storylines ORDER BY topic_key')).rows;
    const ids = new Map(lines.map((l) => [l.topic_key, l.id]));
    const from = routeKey('phase1'),
      to = routeKey('phase2');
    fake.run.mockResolvedValue(
      JSON.stringify({
        edges: [{ from: ids.get(from), to: ids.get(to), type: '赋能', mechanism: '完成验证后启动第二阶段' }],
      }),
    );
    expect((await runContentModelJob(basis!.input, { connect: () => db.connect() })).status).toBe('generated');
    const read = async () => {
      const c = await db.connect();
      try {
        await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const p = await loadKnowledgeProjection(c, ws, scope, 'document');
        return (await timelineAxis(c, ws, scope, p)).data;
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
    };
    const data = await read();
    expect(data.lineEdges.filter((e) => e.basis === 'temporal')).toHaveLength(2);
    expect(data.lineEdges.filter((e) => e.basis === 'cached')).toEqual([
      { from, to, type: '赋能', basis: 'cached', mechanism: '完成验证后启动第二阶段' },
    ]);
    expect(await read()).toEqual(data);
    await db.query(readFileSync('src/modules/content-library/migrations/026-storyline-editorial.sql', 'utf8'));
    await db.query("INSERT INTO content_storyline_member_decisions VALUES ($1,$2,$3,'document','3-2',false)", [
      ws,
      scope,
      routeKey('phase3'),
    ]);
    expect((await prepareSubjectCausality(db, ws, subject.id, scope))!.base.memberHash).toBe(
      basis!.base.memberHash,
    );
    expect((await read()).lineEdges.some((e) => e.basis === 'cached')).toBe(false);
    await db.query('DELETE FROM content_storyline_member_decisions WHERE workspace_id=$1', [ws]);
    await db.query("UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id='3-2'", [ws]);
    expect((await read()).lineEdges.some((e) => e.basis === 'cached')).toBe(false);
    expect(fake.run).toHaveBeenCalledTimes(1);
    expect(fake.complete).not.toHaveBeenCalled();
  } finally {
    await fixture.close();
  }
});
