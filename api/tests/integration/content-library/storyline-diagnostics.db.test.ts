import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { createEntry } from '../../../src/kernel/registry/index.js';
import { runPipelineQcAll,runPipelineQcForWorkspace,qcDay } from '../../../src/modules/content-library/qc/runner.js';
import {upsertGoldStandard} from '../../../src/modules/content-library/qc/goldStandards.js';
import { withWorkspaceTx } from '../../../src/kernel/workspace/index.js';
import { routeKey } from '../../../src/modules/content-library/storylines/ruleRouting.js';

const ws = randomUUID(),
  foreign = randomUUID(),
  scope = randomUUID();
let selected: string | null = null;
let fixture: Awaited<ReturnType<typeof routingTestDatabase>>;
const app = Fastify();
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (req: any) => {
    req.auth = { workspace: selected && { id: selected } };
  },
}));
vi.mock('../../../src/kernel/workspace/index.js', async (original) => ({
  ...(await original<object>()),
  withWorkspaceTx: async (id: string, fn: Function) => {
    const db = await fixture.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query(`SET LOCAL app.workspace_id='${id}'`);
      const r = await fn(db);
      await db.query('COMMIT');
      return r;
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    } finally {
      db.release();
    }
  },
}));
beforeAll(async () => {
  fixture = await routingTestDatabase([ws, foreign]);
  const db = fixture.pool;
  await db.query(`CREATE TABLE mn_runs(workspace_id uuid, state text, created_at timestamptz,finished_at timestamptz,module text,axis text);
    CREATE TABLE mn_relations(workspace_id uuid,status text,evidence jsonb);
    CREATE TABLE mn_commitments(workspace_id uuid,state text,due_at timestamptz,node_status text);
    CREATE TABLE v_commitment_ledger(workspace_id uuid,state text,unowned boolean);
    CREATE TABLE mn_unresolved_mentions(workspace_id uuid,status text,created_at timestamptz);
    CREATE TABLE ceo_l4_dirty(workspace_id uuid,created_at timestamptz,cleared_at timestamptz,dirty_at timestamptz);
    CREATE TABLE content_facts(asset_id text,is_current boolean)`);
  await db.query(readFileSync('src/modules/content-library/migrations/016-qc-daily.sql', 'utf8'));
  await db.query("UPDATE workspaces SET settings=$2,slug='diag' WHERE id=$1", [
    ws,
    { contentLibraryQuality: { dropLowSignal: true } },
  ]);
  const subject = await createEntry(db, ws, {
    name: '试点团队',
    kind: 'entity',
    role: 'subject',
    state: 'confirmed',
  });
  const topics = new Map<string, string>();
  for (const name of ['运力扩张', '单节点', '近日活动', '稳定项', '重复项', '旧项', '人工归属']) {
    topics.set(name, (await createEntry(db, ws, { name, kind: 'topic', state: 'confirmed' })).id);
  }
  await db.query("INSERT INTO content_dashboard_config VALUES ($1,'route','capacity',$2,$3,$4)", [
    ws,
    { priority: 10, signal: 'high', subjectsAny: ['试点团队'], matchAny: ['只用于路由'], goal: '运力扩张' },
    topics.get('运力扩张'),
    subject.id,
  ]);
  await db.query(
    "INSERT INTO content_dashboard_config(workspace_id,kind,external_id,data) VALUES ($1,'okr','o',$2)",
    [ws, { krs: [{ id: 'kr1', routeIds: ['capacity'] }] }],
  );
  for (const [key, topic, count, tier] of [
    ['芽', '单节点', 1, 'low'],
    ['动', '近日活动', 3, 'medium'],
    ['稳', '稳定项', 3, 'medium'],
    ['双一', '重复项', 3, 'medium'],
    ['双二', '重复项', 3, 'medium'],
    ['强', '运力扩张', 2, 'high'],
    ['旧', '旧项', 3, 'medium'],
    [routeKey('capacity'), '人工归属', 3, 'medium'],
  ] as const) {
    const row = await db.query(
      `INSERT INTO content_storylines(workspace_id,topic_key,label,topic_id,label_source,health_state)
      VALUES ($1,$2,$3,$4,'manual',$5) RETURNING id`,
      [ws, key, topic, topics.get(topic), key === '旧' ? 'dead' : 'alive'],
    );
    for (let i = 0; i < count; i++) {
      const id = key + i;
      await db.query(
        `INSERT INTO assets(workspace_id,id,title,metadata,confidentiality,source_kind,signal_tier)
        VALUES ($1,$2,'可见证据',$3,'public','document',$4)`,
        [ws, id, { archive: { documentDate: key === '动' ? new Date().toISOString() : '2020-01-01' } }, tier],
      );
      await db.query("INSERT INTO content_document_candidates VALUES ($1,$2,'cited')", [ws, id]);
      await db.query(
        "INSERT INTO content_storyline_members(workspace_id,storyline_id,ordinal,source_kind,source_id,role,event) VALUES ($1,$2,$3,'document',$4,'evidence',$5)",
        [ws, row.rows[0].id, i + 1, id, { subjectId: subject.id }],
      );
    }
  }
  await app.register((await import('../../../src/modules/content-library/routes/knowledge.js')).knowledgeRoutes, {
    prefix: '/api/v1/content-library',
  });
});
afterAll(async () => {
  await app.close();
  await fixture?.close();
});
const endpoint = '/api/v1/content-library/storylines/diagnostics';
it('诊断计数接口快照覆盖八类，逐行与重放一致，普通读取对数据和 QC 历史均为零写入', async () => {
  const snapshot = async () =>
    Promise.all(
      [
        'content_storylines',
        'content_storyline_members',
        'assets',
        'workspaces',
        'content_dashboard_config',
        'content_qc_daily',
      ].map(
        async (table) =>
          (
            await fixture.pool.query(
              'SELECT xmin::text AS version,to_jsonb(t) AS data FROM ' + table + ' t ORDER BY to_jsonb(t)::text',
            )
          ).rows,
      ),
    );
  const before = await snapshot();
  selected = null;
  expect((await app.inject({ method: 'GET', url: endpoint })).statusCode).toBe(403);
  selected = ws;
  const get = async (url = endpoint) => (await app.inject({ method: 'GET', url })).json();
  const result = await get();
  expect(result.counts).toMatchInlineSnapshot(`
    {
      "active": 1,
      "anchor_candidate": 1,
      "archived": 1,
      "dirty": 1,
      "new": 2,
      "okr_candidate": 1,
      "split_review": 2,
      "stable": 1,
    }
  `);
  expect(result.qc).toEqual({ total: 8, singletons: 1, singletonRatio: 0.125, qualified: 1 });
  expect(result.lines.find((l: any) => l.key === '强').okrMatches).toEqual([
    expect.objectContaining({ routeId: 'capacity', krIds: ['kr1'] }),
  ]);
  expect(await get()).toEqual(result);
  expect((await get(endpoint + '?scopeId=' + scope)).qc.total).toBe(0);
  expect((await get(endpoint + '?source=discussion')).qc.total).toBe(0);
  selected = foreign;
  expect((await get()).lines).toEqual([]);
  expect(await snapshot()).toEqual(before);
});
it('QC 使用同一诊断口径，显式运行后历史记录可读；已保存的旧快照保持原样', async () => {
  selected = ws;
  const db = fixture.pool;
  const day = (await db.query('SELECT (current_date-2)::text AS day')).rows[0].day;
  await db.query(
    "INSERT INTO content_qc_daily(workspace_id,day,overall,status,dimensions) VALUES ($1,$2,90,'ok',$3)",
    [ws, day, JSON.stringify([{ key: 'legacy', value: 1 }])],
  );
  const qc = '/api/v1/content-library/qc';
  const res = await app.inject({ method: 'POST', url: qc + '/run' });
  expect(res.statusCode, res.body).toBe(200);
  const card = res.json();
  expect(card.dimensions.length).toBe(13);
  expect(card.dimensions.find((d: any) => d.key === 'singleton_storyline_ratio')).toMatchObject({
    value: 0.125,
    raw: { num: 1, den: 8 },
  });
  expect(card.dimensions.find((d: any) => d.key === 'qualified_storyline_count')).toMatchObject({
    value: 1,
    raw: { num: 1, den: 8 },
  });
  await app.inject({ method: 'POST', url: qc + '/run' });
  const daily = (await app.inject({ method: 'GET', url: qc + '/daily' })).json();
  const rows = daily.days;
  expect(daily.dimensions.find((d: any) => d.key === 'qualified_storyline_count')).toMatchObject({
    unit: 'count',
    scoreUnit: 'ratio',
  });
  expect(rows).toHaveLength(2);
  expect(rows[0].dimensions).toEqual(card.dimensions);
  expect(rows[1].dimensions).toEqual([{ key: 'legacy', value: 1 }]);
});
it('定时质检逐工作区采集，空工作区的指标分母为 0', async () => {
  const query = vi.fn((sql: string) => fixture.pool.query(sql));
  const withWorkspace = vi.fn(withWorkspaceTx);
  await fixture.pool.query(readFileSync('src/modules/content-library/migrations/028-content-pipeline-runs.sql','utf8'));
  const day = '2021-06-01';
  const results = await runPipelineQcAll({ query, withWorkspace }, new Date(day + 'T10:00:00Z'));
  expect(query).toHaveBeenCalledTimes(1);
  const runs=(await fixture.pool.query("SELECT workspace_id,counts,status FROM content_pipeline_runs WHERE task='quality_check'")).rows;
  expect(runs.map(r=>r.workspace_id).sort()).toEqual([ws,foreign].sort());
  expect(runs.every(r=>r.status==='succeeded' && r.counts.dimensions>0)).toBe(true);
  expect(results.every((r) => !r.error)).toBe(true);
  const { rows } = await fixture.pool.query(
    `SELECT workspace_id, d->'raw' AS raw FROM content_qc_daily
     CROSS JOIN LATERAL jsonb_array_elements(dimensions) d WHERE day=$1 AND d->>'key'='qualified_storyline_count'`,
    [day],
  );
  expect(rows).toHaveLength(2);
  expect(rows.find((r) => r.workspace_id === ws)?.raw).toEqual({ num: 1, den: 8 });
  expect(rows.find((r) => r.workspace_id === foreign)?.raw).toEqual({ num: 0, den: 0 });
});
it('每日体检按当时的范例实测值保存校准结果，同一天重跑保留一份日报', async () => {
  selected = ws;
  const db = fixture.pool;
  const now = new Date(),
    yesterday = new Date(now.getTime() - 86400000);
  await db.query(readFileSync('src/modules/content-library/migrations/029-gold-standards.sql', 'utf8'));
  await db.query(
    "INSERT INTO assets(workspace_id,id,title,source_kind,confidentiality,metadata) VALUES ($1,'gold-doc','对照文档','document','public',$2)",
    [ws, { archive: { signalScore: 4 } }],
  );
  await db.query("INSERT INTO content_document_candidates VALUES ($1,'gold-doc','cited')", [ws]);
  expect(
    await upsertGoldStandard(db, ws, {
      kind: 'document',
      targetId: 'gold-doc',
      title: '质量样本',
      expectedScore: 4,
      tags: ['content'],
    }),
  ).toBeTruthy();
  expect(
    await upsertGoldStandard(db, ws, {
      kind: 'storyline',
      targetId: '强',
      title: '线结构',
      expectedTier: 'high',
      tags: ['structure'],
    }),
  ).toBeTruthy();
  expect(
    await upsertGoldStandard(db, ws, {
      kind: 'synthesis',
      targetId: '强',
      title: '线综述',
      expectedScore: 4,
      tags: ['tension'],
    }),
  ).toBeTruthy();
  await runPipelineQcForWorkspace(db, ws, yesterday);
  await db.query(
    "UPDATE assets SET metadata=jsonb_set(metadata,'{archive,signalScore}','2') WHERE workspace_id=$1 AND id='gold-doc'",
    [ws],
  );
  for (let i = 0; i < 2; i++)
    expect((await app.inject({ method: 'POST', url: '/api/v1/content-library/qc/run' })).statusCode).toBe(200);
  const report = (await app.inject({ method: 'GET', url: '/api/v1/content-library/qc/history' })).json();
  const days = report.calibration.filter((d: any) => [qcDay(now), qcDay(yesterday)].includes(d.day));
  expect(days).toHaveLength(2);
  expect(days.map((d: any) => d.dimensions.find((x: any) => x.key === 'gold_content').score)).toEqual([100, 0]);
  expect(report.evaluation.driftCount).toBe(1);
  expect(report.evaluation.items.find((i: any) => i.kind === 'storyline')).toMatchObject({
    actualTier: 'high',
    passed: true,
  });
  expect(report.evaluation.items.find((i: any) => i.kind === 'synthesis')).toMatchObject({
    actualScore: null,
    passed: null,
  });
  await db.query(
    "DELETE FROM content_gold_standards WHERE workspace_id=$1 AND target_id IN ('强','gold-doc')",
    [ws],
  );
  await db.query("DELETE FROM content_document_candidates WHERE workspace_id=$1 AND asset_id='gold-doc'", [ws]);
  await db.query("DELETE FROM assets WHERE workspace_id=$1 AND id='gold-doc'", [ws]);
});
it('低信号讨论过滤发生在归位前，固定成员、外部关键节点和本地固定节点豁免，私聊及受限证据不可见', async () => {
  const db = fixture.pool;
  for (const id of ['drop', 'local', 'external', 'member', 'dm', 'private']) {
    await db.query(
      `INSERT INTO assets(workspace_id,id,title,metadata,source_kind,signal_tier,pinned,confidentiality)
      VALUES ($1,$2,'试点团队 只用于路由',$3,'discussion','low',$4,$5)`,
      [
        ws,
        id,
        { discussion: { scopeId: scope, isDM: id === 'dm', signalScore: 0.5 } },
        id === 'local',
        id === 'private' ? 'secret' : 'public',
      ],
    );
  }
  await db.query(
    "INSERT INTO content_dashboard_config(workspace_id,kind,external_id,data) VALUES ($1,'pin','external',$2)",
    [ws, { pinned: true }],
  );
  const line = (
    await db.query(
      "INSERT INTO content_storylines(workspace_id,topic_key,label,scope_id) VALUES ($1,'legacy-pin','历史',$2) RETURNING id",
      [ws, scope],
    )
  ).rows[0];
  await db.query(
    "INSERT INTO content_storyline_members(workspace_id,storyline_id,ordinal,source_kind,source_id,role,event,pinned) VALUES ($1,$2,1,'discussion','member','evidence','{}',true)",
    [ws, line.id],
  );
  selected = ws;
  const url = endpoint + '?source=discussion&scopeId=' + scope;
  const get = async () => (await app.inject({ method: 'GET', url })).json();
  const gated = await get();
  expect(gated.gate).toEqual({ signalTypes: [], enabled: true, kept: 3, excluded: [{ kind: 'discussion', id: 'drop' }] });
  expect(gated.lines[0].signal).toMatchObject({ count: 3, score5: 2.5, tier: 'low' });
  expect((await fixture.runCli('diag', '--scope', scope, '--source', 'discussion')).matched).toBe(3);
  await db.query("UPDATE workspaces SET settings='{}' WHERE id=$1", [ws]);
  const off = await get();
  expect(off.gate).toEqual({ signalTypes: [], enabled: false, kept: 4, excluded: [] });
  expect(JSON.stringify(off)).not.toContain('"private"');
});
