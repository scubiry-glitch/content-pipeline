import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { it, afterAll, beforeAll, expect, vi } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { createEntry } from '../../../src/kernel/registry/index.js';
import { routeKey } from '../../../src/modules/content-library/storylines/ruleRouting.js';
import { knowledgeViewRoutes } from '../../../src/modules/content-library/routes/views.js';

const [ws, other, scope, side, foreign] = Array.from({ length: 5 }, () => randomUUID());
let fixture: Awaited<ReturnType<typeof routingTestDatabase>>;
const app = Fastify(),
  key = routeKey('deliver');
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (req: any) => {
    req.auth = { workspace: { id: ws }, user: { id: 'reader' } };
  },
}));
vi.mock('../../../src/kernel/workspace/index.js', async (orig) => ({
  ...(await orig<object>()),
  withWorkspaceTx: async (id: string, read: Function) => {
    const c = await fixture.pool.connect();
    try {
      await c.query('BEGIN READ ONLY');
      await c.query("SET LOCAL app.workspace_id='" + id + "'");
      const r = await read(c);
      expect((await c.query('SHOW transaction_read_only')).rows[0].transaction_read_only).toBe('on');
      return r;
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  },
}));
const get = (section: string, extra = '', s = scope) =>
  app.inject({
    method: 'GET',
    url: '/api/v1/knowledge/goal-board?workspaceId=' + ws + '&scopeId=' + s + '&section=' + section + extra,
  });
beforeAll(async () => {
  fixture = await routingTestDatabase([ws, other]);
  const db = fixture.pool;
  await db.query(`CREATE TABLE mn_scopes(id uuid PRIMARY KEY,workspace_id uuid);
 ALTER TABLE assets ADD COLUMN created_at timestamptz,ADD COLUMN updated_at timestamptz;
 ALTER TABLE v_question_ledger ADD COLUMN source text,ADD COLUMN created_at timestamptz,ADD COLUMN updated_at timestamptz,ADD COLUMN display_state text,ADD COLUMN proposed_relation_count integer`);
  await db.query('INSERT INTO mn_scopes VALUES($1,$2),($3,$2),($4,$5)', [scope, ws, side, foreign, other]);
  const subject = await createEntry(db, ws, {
      name: '海港',
      kind: 'entity',
      role: 'subject',
      state: 'confirmed',
    }),
    topic = await createEntry(db, ws, { name: '验收', kind: 'topic', state: 'confirmed' });
  await db.query("INSERT INTO content_dashboard_config VALUES($1,'route','deliver',$2,$3,$4)", [
    ws,
    { subjectsAny: ['海港'], matchAny: ['验收'], signal: 'high', dimension: '战术', goal: '试行交付' },
    topic.id,
    subject.id,
  ]);
  const enrichment = {
    consensusMap: {
      tensions: [
        { essence: '进度与抽查难以兼顾', intensity: '高', status: '未解' },
        { essence: '已解决的冲突', intensity: '高', status: '已解' },
        { essence: '普通分歧', intensity: '中' },
        '强度未知',
      ],
    },
    factCheck: {
      claims: [
        { claim: '尾款仍需核验', status: '待核验', evidence: '核对回执' },
        { claim: '原文已说明日期', status: '原文有据' },
        { claim: '已证伪', status: 'refuted' },
      ],
    },
  };
  for (const [id, kind, s, owner, privacy] of [
    ['d', 'document', scope, ws, 'public'],
    ['disc', 'discussion', scope, ws, 'public'],
    ['held', 'document', scope, ws, 'secret'],
    ['side', 'document', side, ws, 'public'],
    ['dm', 'discussion', scope, ws, 'public'],
    ['d', 'document', foreign, other, 'public'],
  ] as const) {
    const d = {
      subjects: ['海港'],
      groupId: 'demo',
      scopeId: s,
      date: '2026-12-03',
      factCheck: { facts: [{ claim: '需核对客户回执', status: 'questionable', source: '会议要点' }] },
      consensusMap: { tensions: [{ essence: '讨论的大额差异', intensity: 'high', status: 'open' }] },
    };
    const meta =
      kind === 'document'
        ? { scopeId: s, archive: { documentDate: '2026-12-01', enrichment } }
        : { scopeId: s, discussion: { ...d, isDM: id === 'dm' } };
    await db.query(
      'INSERT INTO assets(workspace_id,id,title,source_kind,confidentiality,metadata) VALUES($1,$2,$3,$4,$5,$6)',
      [owner, id, '海港验收' + id, kind, privacy, meta],
    );
    if (kind === 'document')
      await db.query("INSERT INTO content_document_candidates VALUES($1,$2,'cited')", [owner, id]);
  }
  await db.query(
    `INSERT INTO assets(workspace_id,id,title,source_kind,confidentiality,metadata)
 SELECT $1,'free-'||n,'独立来源','document','public',jsonb_build_object('scopeId',$2::text,'archive',jsonb_build_object('enrichment',jsonb_build_object('factCheck',jsonb_build_object('claims',jsonb_build_array(jsonb_build_object('claim','样本'||n,'status','unverified')))))) FROM generate_series(1,205) n`,
    [ws, scope],
  );
  await db.query(
    "INSERT INTO content_document_candidates SELECT workspace_id,id,'cited' FROM assets WHERE id LIKE 'free-%'",
  );
  await app.register(knowledgeViewRoutes, { prefix: '/api/v1/knowledge' });
});
afterAll(async () => {
  await app.close();
  await fixture?.close();
});
it('按参考维度列出全部线、可核实的进展及风险；人工目标仅在确认的范围生效', async () => {
  const before = await get('goals');
  expect(before.statusCode, before.body).toBe(200);
  const board = before.json().data;
  expect(board.summary).toMatchObject({ lines: 1, confirmed: 0, highTensions: 2, pendingFacts: 207 });
  expect(board.goals[0]).toMatchObject({
    key,
    dimensions: ['战术'],
    goal: '试行交付',
    confirmed: false,
    members: 2,
    lastAt: '2026-12-03T00:00:00.000Z',
    highTensions: 2,
    pendingFacts: 2,
  });
  const db = fixture.pool;
  await db.query(readFileSync('src/modules/content-library/migrations/026-storyline-editorial.sql', 'utf8'));
  for (const [s, g] of [
    [side, '旁区目标'],
    [scope, '确认交付凭据'],
  ])
    await db.query(
      "INSERT INTO content_storyline_confirmed_goals(workspace_id,scope_id,line_key,goal,revision,confirmed_by) VALUES($1,$2,$3,$4,1,'reviewer')",
      [ws, s, key, g],
    );
  const reviewed = (await get('goals')).json().data;
  expect(reviewed.goals[0]).toMatchObject({ goal: '确认交付凭据', confirmed: true });
  expect(reviewed.summary.confirmed).toBe(1);
});
it('跨节点筛出未解高张力和待核验事实，保留未归线的证据；分页与摘要使用同一范围', async () => {
  const tensions = (await get('tensions')).json().data;
  expect(tensions.items.map((t: any) => t.text).sort()).toEqual(
    ['讨论的大额差异', '进度与抽查难以兼顾'].sort(),
  );
  const all = (await get('tensions', '&severity=all')).json().data;
  expect(all.items.map((t: any) => t.text)).toContain('强度未知');
  expect(all.items.map((t: any) => t.text)).not.toContain('已解决的冲突');
  const facts = (await get('facts', '&dimension=' + encodeURIComponent('战术'))).json().data;
  expect(facts.items.map((f: any) => f.text).sort()).toEqual(['尾款仍需核验', '需核对客户回执'].sort());
  expect(facts.items.every((f: any) => f.lineKeys.includes(key) && ['d', 'disc'].includes(f.node.id))).toBe(
    true,
  );
  expect(facts.items.find((f: any) => f.node.kind === 'discussion').evidence).toBe('会议要点');
  const first = (await get('facts', '&dimension=' + encodeURIComponent('其他') + '&limit=200')).json().data;
  const last = (await get('facts', '&dimension=' + encodeURIComponent('其他') + '&limit=200&offset=200')).json()
    .data;
  expect(first.total).toBe(205);
  expect(last.items).toHaveLength(5);
  expect(new Set([...first.items, ...last.items].map((r) => r.node.id)).size).toBe(205);
  expect((await get('goals', '', foreign)).statusCode).toBe(404);
  expect(
    (await app.inject({ method: 'GET', url: '/api/v1/knowledge/goal-board?workspaceId=' + other })).statusCode,
  ).toBe(403);
});
