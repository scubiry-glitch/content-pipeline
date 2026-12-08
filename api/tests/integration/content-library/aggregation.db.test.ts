import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { createEntry } from '../../../src/kernel/registry/index.js';
import { assignStorylineTopic } from '../../../src/modules/content-library/storylines/topics.js';

const scope = randomUUID();
let fixture: Awaited<ReturnType<typeof routingTestDatabase>>;
beforeAll(async () => {
  fixture = await routingTestDatabase([]);
});
afterAll(async () => {
  await fixture?.close();
});

let selectedWorkspace: string | null = null;
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (req: any) => {
    req.auth = { workspace: selectedWorkspace && { id: selectedWorkspace } };
  },
}));
vi.mock('../../../src/kernel/workspace/index.js', async (original) => ({
  ...(await original<object>()),
  withWorkspaceTx: async (ws: string, fn: Function) => {
    const client = await fixture.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL app.workspace_id = '${ws}'`);
      return await fn(client);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  },
}));
it('聚合通过同一入口预演和重建，三轴挂载、拆线溯源、人工保护与隔离重放可通过读取接口核验', async () => {
  const db = fixture.pool,
    id = randomUUID(),
    foreign = randomUUID();
  for (const [owner, slug] of [
    [id, 'aggregate-a'],
    [foreign, 'aggregate-b'],
  ]) {
    await db.query('INSERT INTO workspaces(id,slug) VALUES ($1,$2)', [owner, slug]);
    await createEntry(db, owner, { name: '示例集团', kind: 'entity', role: 'subject', state: 'confirmed' });
    const issue = await createEntry(db, owner, { name: '团体住房', kind: 'topic', state: 'confirmed' });
    for (const axis of ['knowledge', 'people', 'projects'] as const) {
      const group = await createEntry(db, owner, { name: '住房业务', kind: 'axis', axis, state: 'confirmed' });
      await db.query("INSERT INTO kernel_registry_mounts VALUES ($1,$2,$3,'active')", [owner, issue.id, group.id]);
    }
    const closed = await createEntry(db, owner, {
      name: '已撤回挂载',
      kind: 'axis',
      axis: 'projects',
      state: 'confirmed',
    });
    await db.query("INSERT INTO kernel_registry_mounts VALUES ($1,$2,$3,'retracted')", [
      owner,
      issue.id,
      closed.id,
    ]);
  }
  for (let i = 0; i < 18; i++) {
    const n = 'd' + i;
    await db.query(
      `INSERT INTO assets(workspace_id,id,title,metadata,source_kind,confidentiality)
      VALUES ($1,$2,$3,$4,'document','public')`,
      [id, n, '示例集团 ' + (i === 17 ? '待议' : '团体住房'), { scopeId: scope }],
    );
    await db.query("INSERT INTO content_document_candidates VALUES ($1,$2,'cited')", [id, n]);
    await db.query("INSERT INTO content_document_facets VALUES ($1,$2,'party','示例集团')", [id, n]);
    if (i < 16)
      await db.query("INSERT INTO content_document_facets VALUES ($1,$2,'city',$3)", [
        id,
        n,
        i < 8 ? '上海' : '北京',
      ]);
  }
  const { readAggregation, moveGraphLine } = await import(
    '../../../src/modules/content-library/storylines/aggregationRepository.js'
  );
  const before = await fixture.runCli('aggregate-a', '--scope', scope);
  expect(before.aggregation).toMatchObject({ lines: 3, memberships: 17, review: 1, groups: 3 });
  const first = await fixture.runCli('aggregate-a', '--scope', scope, '--apply');
  expect(first).toMatchObject({
    aggregation: { evidenceLinesWritten: 1, membersWritten: 17, lines: 3, review: 1 },
  });
  const read = () => readAggregation(db, id, scope);
  const view = await read();
  expect(view.lines.map((l) => l.members.length).sort((a, b) => a - b)).toEqual([1, 8, 8]);
  expect(view.groups.map((g) => g.axis).sort()).toEqual(['knowledge', 'people', 'projects']);
  const roots = view.origins;
  expect(roots).toHaveLength(1);
  expect(roots[0].id).toBeTruthy();
  expect(view.lines.every((l) => l.members.every((m) => m.origins.includes(roots[0].key)))).toBe(true);
  expect((await readAggregation(db, foreign, scope)).lines).toEqual([]);
  expect((await readAggregation(db, id, randomUUID())).lines).toEqual([]);
  expect((await fixture.runCli('aggregate-a', '--scope', scope, '--apply')).aggregation).toMatchObject({
    evidenceLinesWritten: 0,
    membersWritten: 0,
  });
  expect(await read()).toEqual(view);
  const { knowledgeRoutes } = await import('../../../src/modules/content-library/routes/knowledge.js');
  const app = Fastify();
  await app.register(knowledgeRoutes, { prefix: '/api/v1/content-library' });
  const request = () => app.inject({ method: 'GET', url: '/api/v1/content-library/storylines/aggregation?scopeId=' + scope });
  try {
    expect((await request()).statusCode).toBe(403);
    selectedWorkspace = foreign;
    expect((await request()).json().lines).toEqual([]);
    selectedWorkspace = id;
    expect((await request()).json()).toEqual(JSON.parse(JSON.stringify(view)));
  } finally {
    selectedWorkspace = null;
    await app.close();
  }
  // Sibling facet views share one durable origin, but a human move targets exactly one displayed key.
  await db.query(
    readFileSync('src/modules/content-library/migrations/025-graph-subject-assignments.sql', 'utf8'),
  );
  await db.query('CREATE TABLE mn_scopes(id uuid PRIMARY KEY,workspace_id uuid)');
  await db.query('INSERT INTO mn_scopes VALUES ($1,$2)', [scope, id]);
  const target = await createEntry(db, id, {
    kind: 'entity',
    role: 'subject',
    name: '异地主体',
    state: 'confirmed',
  });
  const selected = view.lines.find((l) => l.facet)!;
  const conn = await db.connect();
  try {
    await conn.query('BEGIN');
    await moveGraphLine(conn, id, scope, selected.key, target.id);
    await conn.query('COMMIT');
  } finally {
    conn.release();
  }
  await fixture.runCli('aggregate-a', '--scope', scope, '--apply', '--full');
  for (const line of (await read()).lines) {
    const previous = view.lines.find((l) => l.key === line.key)!;
    expect(line.members).toEqual(previous.members);
    expect(line.subjects).toEqual(line.key === selected.key ? [target.id] : previous.subjects);
  }
  await db.query("UPDATE content_storylines SET label='人工定名', label_source='manual' WHERE id=$1", [
    roots[0].id,
  ]);
  await assignStorylineTopic(db, id, roots[0].id, null, 'manual');
  expect(
    (await fixture.runCli('aggregate-a', '--scope', scope, '--apply', '--full')).aggregation.evidenceLinesWritten,
  ).toBe(0);
  const manual = await read();
  expect(manual.lines).toHaveLength(1);
  expect(manual.lines[0]).toMatchObject({ label: '人工定名', topicId: null, fixed: true });
  expect(manual.lines[0].members).toHaveLength(17);
  await db.query("INSERT INTO v_question_ledger VALUES ($1,'fresh','示例集团 团体住房',NULL,ARRAY[$2]::uuid[])", [
    id,
    scope,
  ]);
  const afterClear = await read();
  expect(afterClear.lines[0].members).toHaveLength(17);
  expect(afterClear.review).toContainEqual(expect.objectContaining({ id: 'fresh', reason: 'protected' }));
}, 20000);

it('读模型吸收已有的确认议题线，每条旧成员关系都可回溯，写入入口不会改写这些原线', async () => {
  const db = fixture.pool,
    owner = randomUUID();
  await db.query("INSERT INTO workspaces(id,slug) VALUES ($1,'historic-aggregate')", [owner]);
  await createEntry(db, owner, { name: '住房中心', kind: 'entity', role: 'subject', state: 'confirmed' });
  const issue = await createEntry(db, owner, { name: '定价改革', kind: 'topic', state: 'confirmed' });
  for (const id of ['a', 'b', 'c', 'd']) {
    await db.query("INSERT INTO v_question_ledger VALUES ($1,$2,'住房中心讨论定价改革',NULL,'{}')", [owner, id]);
  }
  for (const [key, n] of [
    ['parent', 4],
    ['subset', 3],
    ['protected', 1],
  ] as const) {
    const line = (
      await db.query(
        `INSERT INTO content_storylines(workspace_id,topic_key,label,topic_id,label_source) VALUES ($1,$2,'定价改革',$3,$4) RETURNING id`,
        [owner, key, issue.id, key === 'protected' ? 'manual' : 'auto'],
      )
    ).rows[0].id;
    await db.query(
      `INSERT INTO content_storyline_members(workspace_id,storyline_id,source_kind,source_id,ordinal,event,role)
      SELECT $1,$2,'meeting_question',id,ord,'{}','question' FROM unnest($3::text[]) WITH ORDINALITY AS m(id,ord)`,
      [owner, line, ['a', 'b', 'c', 'd'].slice(0, n)],
    );
  }
  await db.query(
    `INSERT INTO content_storyline_members(workspace_id,storyline_id,source_kind,source_id,ordinal,event,role)
    SELECT workspace_id,id,'meeting_question','a',5,'{}','evidence' FROM content_storylines
    WHERE workspace_id=$1 AND topic_key='parent'`,
    [owner],
  );
  const { readAggregation, moveGraphLine } = await import(
    '../../../src/modules/content-library/storylines/aggregationRepository.js'
  );
  const result = await readAggregation(db, owner, null);
  expect(result.lines.map((l) => l.key)).toEqual(['parent', 'protected']);
  expect(result.lines[0].members.find((m) => m.id === 'a')?.memberIds).toHaveLength(3);
  const roots = result.lines[0].members.map((m) => m.origins);
  expect(roots).toEqual([['parent', 'subset'], ['parent', 'subset'], ['parent', 'subset'], ['parent']]);
  expect((await fixture.runCli('historic-aggregate', '--apply')).aggregation).toMatchObject({
    membersWritten: 0,
    evidenceLinesWritten: 0,
  });
  expect(
    (await db.query('SELECT count(*)::int AS n FROM content_storyline_members WHERE workspace_id=$1', [owner]))
      .rows[0].n,
  ).toBe(9);
});

it('议题证据写回失败，当前事务的路由线、成员和主体指纹一起回滚，重试可恢复', async () => {
  const db = fixture.pool,
    owner = randomUUID();
  await db.query("INSERT INTO workspaces(id,slug) VALUES ($1,'aggregate-rollback')", [owner]);
  const subject = await createEntry(db, owner, {
    name: '运输中心',
    kind: 'entity',
    role: 'subject',
    state: 'confirmed',
  });
  const route = await createEntry(db, owner, { name: '年度计划', kind: 'topic', state: 'confirmed' });
  await createEntry(db, owner, { name: '运力提升', kind: 'topic', state: 'confirmed' });
  await db.query("INSERT INTO content_dashboard_config VALUES ($1,'route','planning',$2,$3,$4)", [
    owner,
    {
      priority: 10,
      subjectsAny: ['运输中心'],
      matchAny: ['年度计划'],
      signal: 'high',
    },
    route.id,
    subject.id,
  ]);
  await db.query(
    "INSERT INTO v_question_ledger VALUES ($1,'q1','运输中心 年度计划',NULL,'{}'),($1,'q2','运输中心 运力提升',NULL,'{}')",
    [owner],
  );
  await db.query(`CREATE FUNCTION reject_aggregation() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'aggregate fixture failure'; END $$;
    CREATE TRIGGER reject_aggregation BEFORE INSERT ON content_storylines FOR EACH ROW
    WHEN (NEW.topic_key LIKE 'agg:%') EXECUTE FUNCTION reject_aggregation()`);
  try {
    await expect(fixture.runCli('aggregate-rollback', '--apply')).rejects.toThrow(/aggregate fixture failure/);
    for (const table of ['content_storylines', 'content_storyline_members', 'content_storyline_subject_hashes']) {
      expect(
        (await db.query('SELECT count(*)::int AS n FROM ' + table + ' WHERE workspace_id=$1', [owner])).rows[0].n,
      ).toBe(0);
    }
  } finally {
    await db.query('DROP TRIGGER reject_aggregation ON content_storylines');
  }
  expect(await fixture.runCli('aggregate-rollback', '--apply')).toMatchObject({
    linesWritten: 1,
    hashesWritten: 1,
    aggregation: { evidenceLinesWritten: 1, membersWritten: 1, lines: 2 },
  });
});
