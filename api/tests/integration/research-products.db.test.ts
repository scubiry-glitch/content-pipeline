import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import Fastify from 'fastify';
import { workspaceTestDatabase } from '../helpers/workspaceTestDatabase.js';
import { archive98, archive99 } from '../fixtures/tenantResearchReplay.js';
import {
  gateNames,
  hash,
  initialProducts,
  type Config,
  type Evidence,
} from '../../src/modules/research-products/contracts.js';
import { researchRoutes } from '../../src/modules/research-products/routes.js';
import {
  archiveTopics,
  compose,
  filterTopics,
  type ResearchModel,
} from '../../src/modules/research-products/composition.js';
import { searchChannel } from '../../src/modules/research-products/publicSearch.js';
import {
  claimRun,
  createIssue,
  decide,
  dueIssues,
  getProduct,
  getRun,
  putProduct,
  saveEvidence,
  selectTopic,
  type Run,
  type Tx,
} from '../../src/modules/research-products/store.js';
import { processNext, retry } from '../../src/modules/research-products/worker.js';
import { deliver, reconcile } from '../../src/modules/research-products/delivery.js';
import { render } from '../../src/modules/research-products/render.js';

const a = randomUUID(),
  b = randomUUID(),
  role = 'research_test_' + a.replaceAll('-', '');
const fixtureModel: ResearchModel = async (_task, instructions, d: any) => {
  const ids = (d.evidence ?? []).map((e: Evidence) => e.id);
  const ref = ids[0];
  if (instructions.includes('T1 到 T8')) {
    const list = d.scope.includes('江苏银行') ? archive99.topics : archive98.selected_topics;
    return {
      topics: list.map((t) => ({
        key: t.title,
        title: t.title,
        mechanism: t.T6.slice(5),
        tier: t.tier,
        scores: { density: 8, momentum: 8, importance: 8, actionability: 8, weighted: 8 },
        density: { N: 0, S: 0, L: 0, R: 0 },
        responsible: d.scope,
        action: '核对条线落实进度',
        evidenceIds: ids,
        gates: Object.fromEntries(
          gateNames.map((k) => [k, { status: 'pass', reason: '测试门控对应本期证据' }]),
        ),
      })),
      rejected: [],
    };
  }
  if (instructions.includes('dateNote')) {
    const sections =
      d.date === '2026-12-08' ? ['政策', '同业', '消保', '不良', '国际'] : ['政策', '同业', '消保', '国际'];
    return {
      date: d.date,
      dateNote: '',
      keyData: [{ label: '报期', value: d.date, evidenceId: ref }],
      sections: sections.map((s) => ({
        title: s,
        items: [
          {
            title: s + ' · ' + d.date,
            fact: s + '样本第' + (sections.indexOf(s) + 1) + '项 · ' + d.date + ' · ' + d.evidence[0].quote,
            interpretation: '供本区核验',
            evidenceIds: [ref],
          },
        ],
      })),
      insights: [{ text: '核对原始口径', evidenceIds: [ref] }],
      gaps: [],
    };
  }
  if (instructions.includes('counterargument,decision'))
    return {
      claim: '业务传导可按后续文件验证',
      figures: [{ metric: '测试指标 1', basis: '回放用口径', evidenceId: ref }],
      gaps: ['补充后续文件'],
      counterargument: '可能出现不同路径',
      decision: 'CONDITIONAL',
    };
  if (instructions.includes('封面提取四个'))
    return {
      metrics: ['观测期', '区间', '样本', '版本'].map((label, i) => ({
        label,
        value: String(i + 1),
        basis: '回放测试口径',
        evidenceId: ref,
      })),
    };
  if (instructions.includes('指定单页章节')) {
    const paragraphs = ['前提', '观察', '验证'].map((tag) => ({
      text: d.heading + tag + '本段用于验证正文篇幅与中文字体，不构成业务结论。'.repeat(17),
      evidenceIds: [ref],
    }));
    const variants: any = {
      table: {
        columns: ['指标', '依据'],
        rows: [
          ['事实', '可回查'],
          ['假设', '待验证'],
        ],
      },
      mechanism: { steps: ['前提', '传导', '结果'] },
      model: { formula: '收益 = 收入 − 成本', parameters: ['收入口径', '成本口径'] },
      decision: {
        branches: [
          { condition: '证据齐备', action: '继续验证' },
          { condition: '缺少证据', action: '记录缺口' },
        ],
      },
    };
    return {
      title: d.heading,
      paragraphs,
      visual: { kind: d.kind, title: d.heading + '机制', evidenceIds: [ref], ...variants[d.kind] },
    };
  }
  if (instructions.includes('三个不同角度'))
    return {
      questions: ['来源', '机制', '假设'].map((angle) => ({
        angle,
        question: '如何验证' + angle,
        suggestion: '补充依据',
      })),
    };
  if (instructions.includes('newFacts:')) {
    const p = { text: '研究推导的回放段落', evidenceIds: [ref] };
    return {
      title: '专题回放',
      summary: p,
      assumptions: [p, p, p],
      reasoning: [p, p, p],
      scenarios: [p, p, p],
      counterarguments: [p, p],
      actions: [p],
      newFacts: [],
      gaps: [],
    };
  }
  if (instructions.includes('逻辑附件'))
    return {
      cards: Array.from({ length: 15 }, (_, i) => ({
        title: '逻辑 ' + i,
        summary: '证据递进',
        steps: ['前提', '观察'],
        alternative: '替代解释',
        validation: '用原文核对',
        evidenceIds: [ref],
      })),
      takeaways: ['回查来源'],
      supplement: '下一期补齐数据',
    };
  return { sections: [], gaps: [] };
};
const sample = {
  title: '12 月 7 日政策信号（原档摘录）',
  quote: '推动房地产发展新模式基础制度平稳落地，努力稳住房地产市场',
  locator: '12 月 8 日两区门控档案，政策段',
  origin: '新华社受权通稿，原档转引',
  figure: '',
  basis: '',
  channel: '',
  verification: 'single' as const,
  confidentiality: 'public' as const,
  observedAt: '2026-12-07T00:00:00.000Z',
};
const publicSource = {
  url: 'https://fixture.example.test/bulletin',
  publisher: '离线测试发布方',
  publishedAt: sample.observedAt,
  content: sample.quote,
};
const testWs = (id: string) => (id === a ? 'default' : '99wiki');
describe('workspace research products', () => {
  let db: Awaited<ReturnType<typeof workspaceTestDatabase>>, tx: Tx;
  const api = Fastify();
  const fileStub = async () => [
    { name: 'report.pdf', mime: 'application/pdf', data: Buffer.from('isolated fixture') },
  ];
  // Replay the archived single-call format offline, without live search.
  const deps = () => ({
    tx, model: fixtureModel, collect: async () => [], render: fileStub,
    topicPipeline: (run: Run, { model }: { model: ResearchModel }) => compose(run, model),
  });
  beforeAll(async () => {
    db = await workspaceTestDatabase([a, b]);
    await db.pool.query(
      'ALTER TABLE workspaces ADD COLUMN slug text, ADD COLUMN is_shared boolean NOT NULL DEFAULT false',
    );
    await db.pool.query("UPDATE workspaces SET slug=CASE WHEN id=$1 THEN 'default' ELSE '99wiki' END", [a]);
    for (let i = 0; i < 2; i++) {
      await promisify(execFile)(
        process.execPath,
        ['--import', './node_modules/tsx/dist/esm/index.mjs', 'src/scripts/install-research-products.ts'],
        { env: db.cliEnv },
      );
    }
    const installed = await db.pool.query(
      "SELECT workspace_id,product,config->>'owner' AS owner FROM research_products",
    );
    expect(installed.rowCount).toBe(3);
    expect(installed.rows.find((p) => p.product === 'credit-daily')).toMatchObject({
      workspace_id: b,
      owner: '一一',
    });
    await db.pool.query(
      await readFile('src/db/migrations/049-confidentiality-and-egress-audit.sql', 'utf8').then((t) =>
        t.slice(
          t.indexOf('CREATE TABLE IF NOT EXISTS kernel_egress_audit'),
          t.indexOf('ALTER TABLE kernel_egress_audit ENABLE'),
        ),
      ),
    );
    await db.pool.query(`CREATE TABLE assets (workspace_id uuid, is_deleted boolean, is_hidden boolean,
      content text, title text, updated_at timestamptz, created_at timestamptz)`);
    await db.pool.query('CREATE ROLE ' + role + ' NOLOGIN NOSUPERUSER NOBYPASSRLS');
    await db.pool.query('GRANT USAGE ON SCHEMA ' + db.schema + ' TO ' + role);
    await db.pool.query('GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA ' + db.schema + ' TO ' + role);
    await db.pool.query('GRANT DELETE ON research_artifacts TO ' + role);
    tx = async (ws, fn) => {
      const c = await db.pool.connect();
      try {
        await c.query('BEGIN');
        await c.query('SET LOCAL ROLE ' + role);
        await c.query("SELECT set_config('app.workspace_id',$1,true)", [ws]);
        const v = await fn(c);
        await c.query('COMMIT');
        return v;
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      } finally {
        c.release();
      }
    };
    for (const [ws, domain] of [
      [a, '98wiki'],
      [b, '99wiki'],
    ] as const) {
      for (const [key, c] of Object.entries(initialProducts(domain))) {
        await tx(ws, (db) =>
          putProduct(
            db,
            ws,
            key as any,
            { ...c, enabled: true, minCardFacts: 0, minNewFacts: 0, fullPackage: key === 'learning' },
            1,
          ),
        );
      }
    }
    await api.register(researchRoutes, {
      prefix: '/research',
      tx,
      startWorker: false,
      authorize: async (req) => {
        const ws = req.headers['x-test-workspace'] as string;
        if (ws)
          req.auth = {
            workspace: { id: ws, name: 'test', slug: testWs(ws), role: 'owner' },
            user: { id: 'tester' },
            via: 'session',
          } as any;
      },
    });
    await api.ready();
  });
  afterAll(async () => {
    await api.close();
    if (db) {
      await db.pool.query('DROP OWNED BY ' + role).catch(() => {});
      await db.pool.query('DROP ROLE IF EXISTS ' + role);
      await db.close();
    }
  });
  const apiCall = (ws: string, url: string, payload?: any) =>
    api.inject({
      method: payload ? 'POST' : 'GET',
      url: '/research' + url,
      headers: { 'x-test-workspace': ws },
      ...(payload ? { payload } : {}),
    });
  it('imports the two archive shapes, shares one immutable public original and isolates private evidence', async () => {
    for (const [ws, archive] of [
      [a, archive98],
      [b, archive99],
    ] as const) {
      const r = await apiCall(ws, '/topic-archives', archive);
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().accepted).toBe(3);
      await tx(ws, (db) => saveEvidence(db, ws, { entry: sample, publication: publicSource }));
    }
    expect((await apiCall(a, '/topic-archives', archive99)).statusCode).toBe(400);
    expect(archiveTopics(archive98, '98wiki').selected[0].gates.T1).toBeNull();
    const privateId = await tx(a, (db) =>
      saveEvidence(db, a, {
        entry: { ...sample, title: '仅98可见', origin: '本区会议', confidentiality: 'secret' },
      }),
    );
    expect(
      (await tx(b, (c) => c.query('SELECT id FROM research_evidence WHERE id=$1', [privateId]))).rows,
    ).toHaveLength(0);
    expect((await tx('', (c) => c.query('SELECT id FROM research_evidence'))).rows).toHaveLength(0);
    expect((await db.pool.query('SELECT count(*)::int AS n FROM research_source_versions')).rows[0].n).toBe(
      1,
    );
    for (const ws of [a, b]) {
      const response = await apiCall(ws, '/products');
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().products).toHaveLength(ws === a ? 1 : 2);
    }
    expect((await apiCall('', '/products')).statusCode).toBe(403);
  });
  it('replays both issue profiles, applies only local dedup history, gates the two approval stages, and isolates downloads', async () => {
    const out = process.env.RESEARCH_REPLAY_DIR;
    const runs: Run[] = [];
    const expectedDismissals = new Map([
      [a, { title: archive98.rejected_topics[0].title, reason: archive98.rejected_topics[0].reason }],
      [b, { title: archive99.signals.avoided[0].signal, reason: archive99.signals.avoided[0].action }],
    ]);
    // The morning ledger was available before cutoff. A later edition must not leak into the replay.
    await db.pool.query("UPDATE research_topic_archives SET imported_at='2026-12-08T05:00:00+08:00'");
    await db.pool.query(
      `INSERT INTO research_topic_archives(workspace_id,issue_date,digest,archive,imported_at)
       SELECT workspace_id,issue_date,'later',jsonb_set(archive,'{rejected}','[{"title":"截稿后才出现","reason":"晚间"}]'),
       '2026-12-08T23:00:00+08:00' FROM research_topic_archives WHERE workspace_id=$1`,
      [a],
    );
    await tx(b, (db) =>
      saveEvidence(db, b, {
        entry: { ...sample, title: '银行条线独立公告（测试）', origin: '测试银行' },
        publication: { ...publicSource, url: 'https://bank.example.test/notice', publisher: '测试银行' },
      }),
    );
    await tx(b, (db) =>
      saveEvidence(db, b, {
        entry: {
          ...sample,
          title: '银行条线内部观察（测试）',
          origin: '99 本区测试证据',
          confidentiality: 'internal',
        },
      }),
    );
    for (const ws of [a, b]) {
      const calls = await Promise.all(
        [1, 2].map(() => apiCall(ws, '/runs', { product: 'learning', date: '2026-12-08' })),
      );
      expect(calls[0].statusCode, calls[0].body).toBe(200);
      expect(calls[0].json().id).toBe(calls[1].json().id);
      const result = await processNext(ws, {
        ...deps(),
        model: async (task, instructions, data: any) => {
          expect(data.dismissedTopics).toEqual([{ ...expectedDismissals.get(ws), date: '2026-12-08' }]);
          return fixtureModel(task, instructions, data);
        },
        render: out ? render : fileStub,
      });
      expect(result?.state, result?.error).toBe('ready');
      const detail = (await apiCall(ws, '/runs/' + result!.id)).json();
      runs.push(detail);
      expect(detail.result.topics, JSON.stringify(detail.result.rejected)).toHaveLength(3);
      expect(detail.input.history).toHaveLength(0);
      if (out) await exportRun(ws, detail, out);
    }
    const [r98, r99] = runs;
    expect(r98.result.topics[0].title).toContain('房地产');
    expect(r99.result.topics[0].title).toContain('银行');
    expect(JSON.stringify(r99)).not.toContain('仅98可见');
    expect((await apiCall(b, '/runs/' + r98.id)).statusCode).toBe(404);
    expect((await apiCall(b, '/runs/' + r98.id + '/files/report.pdf')).statusCode).toBe(404);
    const t = r98.result.topics[0];
    const reopened = { ...t, title: archive98.rejected_topics[0].title };
    const candidate = { topics: [reopened], rejected: [] };
    expect(filterTopics(r98, candidate).topics).toHaveLength(0);
    const withIncrement = { ...reopened, incremental: '新增分项目结算数据' };
    expect(filterTopics(r98, { ...candidate, topics: [withIncrement] }).topics).toHaveLength(1);
    expect(
      filterTopics({ ...r98, input: { ...r98.input, history: [{ ...t, date: '2026-11-30' }] } }, r98.result)
        .topics.length,
    ).toBe(2);
    expect(filterTopics(r99, r99.result).topics.length).toBe(3);
    expect(() =>
      filterTopics(r99, {
        ...r99.result,
        topics: [{ ...r99.result.topics[0], evidenceIds: [r98.input.evidence![0].id] }],
      }),
    ).toThrow(/证据/);
    const [s1, s2] = await Promise.all(
      [1, 2].map(() => tx(b, (c) => selectTopic(c, b, r99.id, r99.result.topics[0].key))),
    );
    expect(s1.id).toBe(s2.id);
    expect((await processNext(b, deps()))?.state).toBe('awaiting_card');
    expect(await processNext(b, deps())).toBeNull();
    let s = await tx(b, (c) => getRun(c, b, s1.id));
    await expect(
      tx(a, (c) => decide(c, a, s.id, { role: 'owner', id: 'a' }, 'card', s.result.approvalDigest, true, '')),
    ).rejects.toThrow(/不存在/);
    const oldDigest = s.result.approvalDigest;
    await expect(
      tx(b, (c) => decide(c, b, s.id, { role: 'member', id: 'user' }, 'card', oldDigest, true, '')),
    ).rejects.toThrow(/权限/);
    await tx(b, (c) =>
      decide(c, b, s.id, { role: 'owner', id: 'tester' }, 'card', oldDigest, true, '按给定证据立项'),
    );
    const studyDeps = {
      ...deps(),
      render: out
        ? render
        : async (_r: Run, _v: any, annex?: boolean) => [
            {
              name: annex ? 'annex.pdf' : 'report.pdf',
              mime: 'application/pdf',
              data: Buffer.from('fixture'),
            },
          ],
    };
    expect((await processNext(b, studyDeps))?.state).toBe('queued');
    const mainBefore = (await apiCall(b, '/runs/' + s.id))
      .json()
      .artifacts.find((f: any) => f.name === 'report.pdf').digest;
    expect((await processNext(b, { ...studyDeps, model: async () => ({ cards: [] }) }))?.state).toBe(
      'failed',
    );
    await tx(b, (c) => retry(c, b, s.id));
    expect((await processNext(b, studyDeps))?.state).toBe('awaiting_final');
    expect(
      (await apiCall(b, '/runs/' + s.id)).json().artifacts.find((f: any) => f.name === 'report.pdf').digest,
    ).toBe(mainBefore);
    s = await tx(b, (c) => getRun(c, b, s1.id));
    expect(s.result.reviews).toHaveLength(2);
    expect(s.result.annex.cards).toHaveLength(15);
    await tx(b, (c) =>
      decide(c, b, s.id, { role: 'owner', id: 'tester' }, 'final', s.result.approvalDigest, true, '终稿确认'),
    );
    if (out) await exportRun(b, (await apiCall(b, '/runs/' + s.id)).json(), out);
  }, 180000);
  it('renders two separate daily issues with a missing section and persists uncertain delivery without resending', async () => {
    const approver = { id: 'tester', role: 'owner', confirmed: true };
    const day = '2026-12-08',
      out = process.env.RESEARCH_REPLAY_DIR;
    await tx(b, (c) =>
      saveEvidence(c, b, {
        entry: {
          ...sample,
          title: '前期测试公告',
          quote: '仅供12月7日报期回放的早期公告',
          origin: '回放公告',
          observedAt: '2026-12-06T04:00:00.000Z',
        },
      }),
    );
    const original = await tx(b, (c) => getProduct(c, b, 'credit-daily'));
    const config: Config = {
      ...original.config,
      delivery: { mode: 'live', account: 'fixture', chat: 'oc_fixture' },
    };
    await tx(b, (c) => putProduct(c, b, 'credit-daily', config, original.revision));
    for (const d of ['2026-12-07', day]) {
      const r = await tx(b, (c) => createIssue(c, b, 'credit-daily', d));
      const result = await processNext(b, { ...deps(), render });
      expect(result?.state, result?.error).toBe('ready');
      const detail = (await apiCall(b, '/runs/' + r.id)).json();
      expect(detail.result.sections).toHaveLength(d === day ? 5 : 4);
      expect(detail.artifacts.some((f: any) => f.name === 'report-page-1.png')).toBe(true);
      if (out) await exportRun(b, detail, out);
      if (d !== day) {
        await deliver(tx, b, r.id, approver, async () => 'om_file', async () => 'om_card');
        const products = (await apiCall(b, '/products')).json().products;
        expect(products.find((p: any) => p.product === 'credit-daily')).toMatchObject({
          has_receipt: true, has_card_receipt: true,
        });
        continue;
      }
      let sends = 0;
      const crash = async () => {
        sends++;
        throw new Error('模拟接收侧成功后断连');
      };
      const withoutRls: Tx = (ws, fn) =>
        tx(ws, async (c) => {
          await c.query('SET LOCAL row_security = off');
          return fn(c);
        });
      await expect(deliver(withoutRls, b, r.id, undefined, crash)).rejects.toThrow(/行级隔离/);
      expect(sends).toBe(0);
      await expect(deliver(tx, b, r.id, undefined, crash)).rejects.toThrow(/人工确认/);
      expect(sends).toBe(0);
      const first = await deliver(tx, b, r.id, approver, crash);
      expect(first.state).toBe('uncertain');
      await deliver(tx, b, r.id, approver, crash);
      expect(sends).toBe(1);
      const [receipt] = (await apiCall(b, '/runs/' + r.id)).json().receipts;
      await tx(b, (c) => reconcile(c, b, r.id, receipt.id, 'om_fixture', 'tester'));
      const after = await deliver(tx, b, r.id, approver, crash);
      expect(after.message_id).toBe('om_fixture');
      expect(sends).toBe(1);
    }
    await tx(b, (c) =>
      putProduct(c, b, 'credit-daily', { ...config, enabled: false }, original.revision + 1),
    );
    await expect(tx(b, (c) => createIssue(c, b, 'credit-daily', day))).rejects.toThrow(/停用/);
    expect((await tx(b, (c) => getProduct(c, b, 'learning'))).config.enabled).toBe(true);
    await tx(b, c => putProduct(c, b, 'credit-daily', original.config, original.revision + 2));
  }, 180000);
  it('keeps historical source versions and groups two republications under the original announcement', async () => {
    const originalUrl = 'https://origin.example.test/policy/1';
    for (const site of ['one', 'two'])
      await tx(b, (c) =>
        saveEvidence(c, b, {
          publication: { ...publicSource, url: 'https://' + site + '.example.test/report' },
          entry: { ...sample, title: '转载 ' + site, origin: site, originalUrl },
        }),
      );
    await tx(b, (c) =>
      saveEvidence(c, b, {
        entry: { ...sample, title: '更正后的原文', quote: '更正版本' },
        publication: { ...publicSource, content: '更正版本' },
      }),
    );
    const versions = await db.pool.query('SELECT digest FROM research_source_versions WHERE url=$1', [
      publicSource.url,
    ]);
    expect(versions.rowCount).toBe(2);
    await expect(
      tx(b, (c) =>
        c.query('UPDATE research_source_versions SET content=$2 WHERE url=$1', [
          publicSource.url,
          '覆盖旧版',
        ]),
      ),
    ).rejects.toThrow(/new public source version/);
    const c = await tx(b, (c) => getProduct(c, b, 'learning'));
    await tx(b, (db) =>
      putProduct(db, b, 'learning', { ...c.config, requireInternalForHot: false }, c.revision),
    );
    const r = await tx(b, (db) => createIssue(db, b, 'learning', '2026-12-08', 1));
    const generated = await processNext(
      b,
      {
        ...deps(),
        model: async (task, instructions, data: any) => {
          const onlyReprints = data.evidence.filter((e: Evidence) => e.originalUrl === originalUrl);
          return fixtureModel(task, instructions, { ...data, evidence: onlyReprints });
        },
      },
      'topics',
    );
    expect(generated?.state, generated?.error).toBe('ready');
    const saved = await tx(b, (db) => getRun(db, b, r.id));
    expect(saved.result.topics).toHaveLength(2);
    expect(saved.result.rejected[0].reason).toContain('T3');
    for (const value of Object.values(saved.result.byTopic) as any[])
      expect(value.independentOriginals).toEqual([originalUrl]);
    const old = await tx(b, (db) =>
      db.query("SELECT input FROM research_runs WHERE workspace_id=$1 AND kind='topics' AND version=1", [b]),
    );
    expect(JSON.stringify(old.rows[0].input)).not.toContain('更正后的原文');
  });
  it('polls subscribed workspaces only, deduplicates publications and scopes feed snapshots', async () => {
    const { createFeedPoller, feedChannels } = await import('../../src/modules/research-products/financeFeeds.js');
    const { freeze } = await import('../../src/modules/research-products/store.js');
    const p = await tx(b, db => getProduct(db, b, 'learning'));
    await tx(b, db => putProduct(db,b,'learning',{...p.config,financeFeeds:true,scheduledAt:'07:00'},p.revision));
    const channel = feedChannels('topics',true)[0];
    const scan = async () => ({ items:[{
      entry:{...sample,channel,title:'银行利率公告'}, publication:{...publicSource,url:'https://example.test/subscribed'}
    }],gaps:[] });
    const poll = createFeedPoller();
    for (const ws of [a,b,b]) await poll(tx, ws, new Date(ws===a?'2026-12-07':Date.now()),scan);
    await createFeedPoller()(tx,b,new Date(),scan);
    for (const ws of [a,b]) {
      const items=await tx(ws, db=>db.query("SELECT id FROM research_evidence WHERE workspace_id=$1 AND entry->>'channel'=$2",[ws,channel]));
      expect(items.rowCount).toBe(ws===b?1:0);
    }
    const item = (await scan()).items[0];
    await tx(b, db => saveEvidence(db,b,{...item,entry:{...item.entry,channel:feedChannels('daily',true)[0]}}));
    await tx(b, db => saveEvidence(db,b,{
      entry:{...item.entry,title:'冰雪装备',quote:'消费经济'},
      publication:{...publicSource,content:'消费经济',url:'https://example.test/noise'}
    }));
    await tx(b, db => createIssue(db,b,'learning','2026-12-11'));
    const claimed=await tx(b, db => claimRun(db,b,'topics'));
    const frozen=await tx(b, db => freeze(db,claimed!,[]));
    expect(frozen.input.evidence!.filter(e=>feedChannels('topics',true).includes(e.channel)).map(e=>e.title)).toEqual(['银行利率公告']);
    await tx(b, db => putProduct(db,b,'learning',p.config,p.revision+1));
  });
  it('extends only public topic baselines to 30 days without widening daily or private scope', async () => {
    const observedAt = '2026-11-19T00:00:00Z';
    const old = await tx(b, db => saveEvidence(db, b, {
      entry: { ...sample, observedAt, title:'前期基线' },
      publication: { ...publicSource, publishedAt: observedAt, url:'https://example.test/base' },
    }));
    const privateId = await tx(b, db => saveEvidence(db, b, {
      entry: { ...sample, observedAt, title:'本区旧材料', confidentiality:'internal' },
    }));
    const { freeze } = await import('../../src/modules/research-products/store.js');
    for (const product of ['learning','credit-daily'] as const) {
      const issue = await tx(b, db => createIssue(db, b, product, '2026-12-12'));
      const job = await tx(b, db => claimRun(db, b, issue.kind));
      const frozen = await tx(b, db => freeze(db, job!, []));
      const ids = frozen.input.evidence!.map(item => item.id);
      expect(ids.includes(old)).toBe(product === 'learning');
      expect(ids).not.toContain(privateId);
    }
  });
  it.each(['learning', 'credit-daily'] as const)('resumes %s rendering with the exact reviewed evidence', async product => {
    const issue = await tx(b, db => createIssue(db, b, product, '2026-12-09'));
    let original: unknown;
    const first = await processNext(b, {
      ...deps(),
      topicPipeline: async r => {
        r.input.evidence!.push({ ...r.input.evidence![0], id: randomUUID(), title: '补搜独立材料' });
        return { topics: [], rejected: [], byTopic: {}, funnel: {} };
      },
      render: async (r, result) => {
        original = JSON.parse(JSON.stringify([r.input.evidence, result]));
        throw Error('模拟排版中断');
      },
    }, issue.kind);
    expect(first).toMatchObject({ id: issue.id, state: 'failed', error: '模拟排版中断' });
    const failed = await tx(b, db => getRun(db, b, issue.id));
    expect(failed.result.renderPending).toBeDefined();
    const audit = await readFile('../03-architecture/ADR/006-research-acceptance.sql', 'utf8');
    const rows = (await tx(b, db => db.query(audit, [b, '2026-12-07']))).rows;
    const daily = rows.filter(row => row.product === 'credit-daily');
    expect(daily[0]).toMatchObject({ delivered: true, card_receipt: true, confirmation_logged: true });
    expect(daily[1]).toMatchObject({ delivered: true, card_receipt: false });
    expect(rows.find(row => row.product === product && row.day === issue.issue_date))
      .toMatchObject({ render_pending: true, pdf: false, delivered: false, card_receipt: false });
    await tx(b, db => retry(db, b, issue.id));
    const forbidden = async (): Promise<never> => { throw Error('不应再次采集或生成'); };
    const next = await processNext(b, {
      tx, model: forbidden, topicPipeline: forbidden, collect: forbidden,
      render: async (r, result) => {
        expect([r.input.evidence, result]).toEqual(original);
        return fileStub();
      },
    }, issue.kind);
    expect(next?.state, next?.error).toBe('ready');
    const done = await tx(b, db => getRun(db, b, issue.id));
    expect(done.result.renderPending).toBeUndefined();
    expect(done.attempts).toBe(2);
    expect((await apiCall(b, '/runs/' + issue.id)).json().receipts).toEqual([]);
  });
  it('discards the unfinished rendering when evidence is explicitly refreshed', async () => {
    const issue = await tx(b, db => createIssue(db, b, 'credit-daily', '2026-12-10'));
    await processNext(b, { ...deps(), render: async () => { throw Error('排版中断'); } }, 'daily');
    expect((await tx(b, db => getRun(db, b, issue.id))).result.renderPending).toBeDefined();
    await tx(b, db => retry(db, b, issue.id, true));
    const queued = await tx(b, db => getRun(db, b, issue.id));
    expect(queued.input.evidence).toBeUndefined();
    expect(queued.result.renderPending).toBeUndefined();
    expect((await processNext(b, deps(), 'daily'))?.state).toBe('ready');
  });
  it('reclaims an expired rendering lease without regenerating or publishing the stale output', async () => {
    const issue = await tx(b, db => createIssue(db, b, 'credit-daily', '2026-12-11'));
    const stale = await processNext(b, {
      ...deps(),
      render: async () => {
        await tx(b, db => db.query(
          "UPDATE research_runs SET lease_until=now()-interval '1 second' WHERE workspace_id=$1 AND id=$2",
          [b, issue.id],
        ));
        const winner = await processNext(b, {
          ...deps(),
          model: async () => { throw Error('不得重复生成'); },
        }, 'daily');
        expect(winner?.state, winner?.error).toBe('ready');
        return [{ name: 'stale.pdf', mime: 'application/pdf', data: Buffer.from('expired') }];
      },
    }, 'daily');
    expect(stale?.error).toContain('租约');
    const detail = (await apiCall(b, '/runs/' + issue.id)).json();
    expect(detail.state).toBe('ready');
    expect(detail.attemptHistory.map((a: any) => a.state)).toEqual(['expired', 'completed']);
    expect(detail.artifacts.map((a: any) => a.name)).not.toContain('stale.pdf');
    expect(detail.receipts).toEqual([]);
  });
  it('schedules by the Shanghai issue date; simultaneous claims and expired leases have one owner', async () => {
    const p = await tx(a, (c) => getProduct(c, a, 'learning'));
    await tx(a, (c) => putProduct(c, a, 'learning', { ...p.config, scheduledAt: '07:03' }, p.revision));
    const instant = new Date('2026-12-04T23:04:00Z');
    await Promise.all([1, 2].map(() => tx(a, (c) => dueIssues(c, a, instant))));
    const jobs = await tx(a, (c) =>
      c.query("SELECT id FROM research_runs WHERE workspace_id=$1 AND issue_date='2026-12-05'", [a]),
    );
    expect(jobs.rowCount).toBe(1);
    const claims = await Promise.all([1, 2].map(() => tx(a, (c) => claimRun(c, a, 'topics'))));
    const [won] = claims.filter(Boolean) as Run[];
    expect(claims.filter(Boolean)).toHaveLength(1);
    await tx(a, (c) =>
      c.query(
        "UPDATE research_runs SET lease_until=now()-interval '1 second' WHERE workspace_id=$1 AND id=$2",
        [a, won.id],
      ),
    );
    const next = await tx(a, (c) => claimRun(c, a, 'topics'));
    expect(next?.claim).not.toBe(won.claim);
    const { finish } = await import('../../src/modules/research-products/store.js');
    await expect(tx(a, (c) => finish(c, won, 'ready', {}))).rejects.toThrow(/租约/);
  });
  it('collects a named public channel once across tenants and keeps custom searches independent', async () => {
    const now = new Date('2026-12-08T00:10:00Z');
    let reads = 0;
    const search = async () => {
      reads++;
      return [{ title: 'test', url: publicSource.url, source: '测试', snippet: '摘录', relevance: 1 }];
    };
    await Promise.all([a, b].map((ws) => searchChannel(tx, ws, '宏观经济政策 权威通稿', search, now)));
    expect(reads).toBe(1);
    await Promise.all([a, b].map((ws) => searchChannel(tx, ws, '私有业务检索', search, now)));
    expect(reads).toBe(3);
    expect((await db.pool.query('SELECT channel FROM research_public_batches')).rows).toEqual([
      { channel: '宏观经济政策 权威通稿' },
    ]);
  });
  it('enforces the actual 99wiki claim and study thresholds on cited external facts', async () => {
    const rs = await tx(b, (c) =>
      c.query("SELECT id FROM research_runs WHERE workspace_id=$1 AND kind='study' LIMIT 1", [b]),
    );
    const study = await tx(b, (c) => getRun(c, b, rs.rows[0].id));
    const sampleEv = study.input.evidence!.find((e) => e.sourceId)!;
    const evidence = Array.from({ length: 10 }, (_, i) => ({
      ...sampleEv,
      id: randomUUID(),
      quote: '已核验测试事实 ' + i,
    }));
    const cfg = initialProducts('99wiki').learning!;
    const run: Run = { ...study, step: 'card', input: { ...study.input, config: cfg, evidence } };
    const evidenceFacts = evidence.map((e) => ({ fact: e.quote, evidenceId: e.id }));
    const normal: ResearchModel = async (task, instructions, ctx) => {
      const value: any = await fixtureModel(task, instructions, ctx);
      if (instructions.includes('preliminaryFacts:')) value.preliminaryFacts = evidenceFacts.slice(0, 6);
      if (instructions.includes('newFacts:')) value.newFacts = evidenceFacts;
      return value;
    };
    expect((await compose(run, fixtureModel)).card.decision).toBe('NO-GO');
    expect((await compose(run, normal)).card.decision).toBe('CONDITIONAL');
    const draft = { ...run, step: 'draft' };
    expect((await compose(draft, normal)).draft.newFacts).toHaveLength(10);
    await expect(
      compose({ ...draft, input: { ...draft.input, priorFacts: [evidenceFacts[0].fact] } }, normal),
    ).rejects.toThrow(/新增事实/);
  });
  async function exportRun(ws: string, r: any, out: string) {
    const dir = join(out, testWs(ws), r.issue_date + '-' + r.kind);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'acceptance.json'),
      JSON.stringify(
        {
          fixtureModel: true,
          archiveSource: '脱敏原档节选',
          scope: r.input.config.scope,
          state: r.state,
          date: r.issue_date,
          result: r.result,
          artifacts: r.artifacts,
          evidence: r.input.evidence,
        },
        null,
        2,
      ),
    );
    for (const file of r.artifacts) {
      const resp = await apiCall(ws, '/runs/' + r.id + '/files/' + file.name);
      await writeFile(join(dir, file.name), resp.rawPayload);
    }
  }
  it('freezes only prior internal citation IDs including merged topics for repeat checks', async()=>{
    const {freeze}=await import('../../src/modules/research-products/store.js');
    const first=await tx(b,db=>createIssue(db,b,'learning','2026-12-01'));
    const topics=[
      {key:'external',evidenceIds:['public','one'],concern:{key:'internal-a',resonance:true,evidenceIds:['one']}},
      {key:'internal-b',concern:{key:'internal-b',evidenceIds:['two']}},
    ];
    await tx(b,db=>db.query("UPDATE research_runs SET state='ready',result=$3 WHERE workspace_id=$1 AND id=$2",
      [b,first.id,JSON.stringify({topics})]));
    const next=await tx(b,db=>createIssue(db,b,'learning','2026-12-02'));
    const claimed=await tx(b,db=>claimRun(db,b,'topics'));
    expect(claimed?.id).toBe(next.id);
    const frozen=await tx(b,db=>freeze(db,claimed!,[],[]));
    expect(frozen.input.priorConcernIds?.sort()).toEqual(['one','two']);
  });
  it('audits citations per frozen topic without exposing private text or counting unused evidence', async () => {
    const audit = await readFile('../03-architecture/ADR/006-research-acceptance.sql', 'utf8');
    const date = '2026-12-04';
    const issue = await tx(b, db => createIssue(db,b,'learning',date));
    const evidence = [
      {id:'local',sourceId:null,verification:'single',quote:'合成私密样本'},
      {id:'public',sourceId:'p',verification:'single',sourceUrl:'https://example.test/1'},
      {id:'pending',sourceId:'q',verification:'pending'},
      {id:'checked',sourceId:'s',verification:'verified',sourceUrl:'https://example.test/2'},
      {id:'unused',sourceId:null,verification:'single'},
    ];
    const topics = [
      {title:'合成私密样本',evidenceIds:['local','local','missing','public','pending','checked'],
        action:'试点',mechanism:'原因',incremental:'新增',counterClaim:'反例',
        concern:{resonance:true,whyNow:'今天',question:'决策',reference:'参考',reconsider:'调整'}},
      {evidenceIds:[],action:'  ',concern:{question:'未决'}},
    ];
    await tx(b, db => db.query(
      "UPDATE research_runs SET input=jsonb_set(input,'{evidence}',$3::jsonb),result=$4 WHERE workspace_id=$1 AND id=$2",
      [b,issue.id,JSON.stringify(evidence),JSON.stringify({topics})]));
    const rows=(await tx(b, db=>db.query(audit,[b,date]))).rows;
    const review=rows.find(row=>row.product==='learning' && row.day===date).topic_checks;
    expect(review).toEqual([
      {ordinal:1,track:'merged',cited:5,internal:1,verified_urls:1,single_urls:1,pending:1,missing:1,
        timing:true,decision:true,countercheck:true},
      {ordinal:2,track:'internal',cited:0,internal:0,verified_urls:0,single_urls:0,pending:0,missing:0,
        timing:false,decision:false,countercheck:false},
    ]);
    expect(JSON.stringify(rows)).not.toContain('合成私密样本');
  });

});
