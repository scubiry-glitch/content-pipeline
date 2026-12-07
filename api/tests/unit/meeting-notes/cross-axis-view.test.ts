/**
 * ADR-005 G3.4 · 跨轴链接改由 v_cross_axis_links 提供（§5.2 / §5.5 / §9.1「跨轴卡片」）
 *
 * - recomputeForScope 默认不再跑旧的 4 条 SQL 规则（MN_CROSSLINK_LEGACY_RULES=1 才跑），
 *   改为把 v_cross_axis_links 同步进 mn_cross_axis_links（兼容层：renderMultiDim 等按 scope 读表的地方）
 *   · count 取边数，不再累加（旧 upsert 的 count = count + EXCLUDED.count 重跑会膨胀，一并修掉）
 *   · 视图里已经没有的同步行只清零（count = 0），不删除
 * - listBySource：直接读 v_cross_axis_links（出边 + 入边），再并上兼容表里的旧规则行
 * - cross-axis-clues 接口过滤 retracted 节点（G3.1 遗留）
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CrossAxisLinkResolver } from '../../../src/modules/meeting-notes/crosslinks/crossAxisLinkResolver.js';

afterEach(() => {
  delete process.env.MN_CROSSLINK_LEGACY_RULES;
});

function db(rowsFor: (sql: string) => any[] = () => []) {
  const query = vi.fn(async (sql: string, _params: any[] = []) => ({ rows: rowsFor(sql) }));
  return { query };
}

describe('recomputeForScope · 视图同步', () => {
  it('默认只做视图同步，不跑旧规则；按 scope 传参', async () => {
    const q = db((sql) => (sql.includes('crosslinks:sync') ? [{ inserted: 2, updated: 1, stale: 3 }] : []));
    const r = new CrossAxisLinkResolver({ db: q } as any);
    const out = await r.recomputeForScope('library', null, 'run-1');
    expect(out).toEqual({ inserted: 2, updated: 1, stale: 3 });
    const sqls = q.query.mock.calls.map((c) => String(c[0]));
    expect(sqls.some((s) => /mn_cognitive_biases|mn_decision_quality|at_risk/.test(s))).toBe(false);
    expect(q.query.mock.calls[0][1]).toEqual([null, null, null, 'run-1']);

    q.query.mockClear();
    await r.recomputeForScope('meeting', 'm1');
    expect(q.query.mock.calls[0][1]).toEqual([null, 'm1', null, null]);
    q.query.mockClear();
    await r.recomputeForScope('project', 'p1', 'run-2');
    expect(q.query.mock.calls[0][1]).toEqual(['p1', null, 'p1', 'run-2']);
  });

  it('同步 SQL：读 v_cross_axis_links；count 取边数不累加；过期行清零不删除', async () => {
    const q = db();
    await new CrossAxisLinkResolver({ db: q } as any).recomputeForScope('library', null);
    const sql = String(q.query.mock.calls[0][0]);
    expect(sql).toMatch(/FROM v_cross_axis_links/);
    expect(sql).toMatch(/INSERT INTO mn_cross_axis_links/);
    expect(sql).toMatch(/count = EXCLUDED\.count/);
    expect(sql).not.toMatch(/mn_cross_axis_links\.count \+/);
    expect(sql).toMatch(/SET count = 0/);
    expect(sql).not.toMatch(/DELETE/i);
    expect(sql).toMatch(/'source', 'v_cross_axis_links'/);
  });

  it('MN_CROSSLINK_LEGACY_RULES=1 时仍跑旧规则，且旧 upsert 不再累加 count', async () => {
    process.env.MN_CROSSLINK_LEGACY_RULES = '1';
    const q = db((sql) => {
      if (sql.includes('FROM mn_cognitive_biases')) return [{ source_id: 'p2', target_id: 'b1', cnt: 1, bias: 'anchoring' }];
      if (sql.includes('INSERT INTO mn_cross_axis_links') && !sql.includes('crosslinks:sync')) return [{ inserted: true }];
      return [];
    });
    const out = await new CrossAxisLinkResolver({ db: q } as any).recomputeForScope('project', 'p1');
    const sqls = q.query.mock.calls.map((c) => String(c[0]));
    expect(sqls.some((s) => s.includes('mn_decision_quality'))).toBe(true);
    expect(sqls.some((s) => s.includes('crosslinks:sync'))).toBe(true);
    const legacyUpsert = sqls.find((s) => s.includes('INSERT INTO mn_cross_axis_links') && !s.includes('crosslinks:sync'))!;
    expect(legacyUpsert).toMatch(/count = EXCLUDED\.count/);
    expect(out.inserted).toBeGreaterThanOrEqual(1);
  });
});

describe('listBySource', () => {
  it('读视图（出边 + 入边）+ 兼容表旧行（排除已同步行 / 清零行），按分数排序', async () => {
    const q = db(() => [
      { origin: 'view', direction: 'out', id: null, source_axis: 'people', source_item_type: 'commitment', source_item_id: 'c1',
        target_axis: 'projects', target_item_type: 'decision', target_item_id: 'd1', relationship: 'implements', score: '90.00', count: 1 },
      { origin: 'view', direction: 'in', id: null, source_axis: 'people', source_item_type: 'commitment', source_item_id: 'c1',
        target_axis: 'knowledge', target_item_type: 'judgment', target_item_id: 'j1', relationship: 'abstracted_from', score: '80', count: 2 },
    ]);
    const links = await new CrossAxisLinkResolver({ db: q } as any).listBySource('people', 'c1', 20);
    const [sql, params] = q.query.mock.calls[0];
    expect(String(sql)).toMatch(/FROM v_cross_axis_links/);
    expect(String(sql)).toMatch(/src_axis = \$1/);
    expect(String(sql)).toMatch(/dst_axis = \$1/);
    expect(String(sql)).toMatch(/FROM mn_cross_axis_links/);
    expect(String(sql)).toMatch(/COALESCE\(l\.count, 0\) > 0/);
    expect(String(sql)).toMatch(/<> 'v_cross_axis_links'/);
    expect(params).toEqual(['people', 'c1', 20]);
    expect(links).toHaveLength(2);
    expect(links[0]).toMatchObject({ targetAxis: 'projects', targetItemId: 'd1', relationship: 'implements', score: 90, direction: 'out' });
    expect(links[1]).toMatchObject({ targetAxis: 'knowledge', direction: 'in', count: 2 });
  });
});

describe('兼容层读取 + cross-axis-clues', () => {
  it('renderMultiDim 读兼容表时跳过清零行', () => {
    const src = readFileSync(join(__dirname, '../../../src/modules/meeting-notes/runs/renderMultiDim.ts'), 'utf8');
    const i = src.indexOf('FROM mn_cross_axis_links');
    expect(src.slice(i, i + 400)).toMatch(/COALESCE\(count, 0\) > 0/);
  });

  it('cross-axis-clues 两个接口里查节点表都过滤 retracted', () => {
    const src = readFileSync(join(__dirname, '../../../src/modules/meeting-notes/router.ts'), 'utf8');
    const start = src.indexOf("fastify.get('/meetings/:id/cross-axis-clues'");
    const end = src.indexOf("fastify.post('/crosslinks/recompute'");
    const sec = src.slice(start, end);
    const froms = sec.match(/FROM mn_(decisions|risks|commitments|judgments|assumptions)\b/g) ?? [];
    expect(froms.length).toBeGreaterThan(0);
    const filters = sec.match(/node_status = 'active'/g) ?? [];
    expect(filters.length).toBeGreaterThanOrEqual(froms.length);
  });
});

describe('migration 045 · tension 是独立的轴（ADR §4.3）', () => {
  const MIG = join(__dirname, '../../../src/modules/meeting-notes/migrations/045-cross-axis-tension-axis.sql');
  const sql = () => readFileSync(MIG, 'utf8');

  it('重建 v_cross_axis_links：mn.tension 归 tension 轴，不再归 meta', () => {
    const s = sql();
    expect(s).toMatch(/CREATE OR REPLACE VIEW v_cross_axis_links/);
    expect(s).toMatch(/WHEN r\.src_type IN \([^)]*'mn\.tension'[^)]*\) THEN 'tension'/);
    expect(s).toMatch(/WHEN r\.dst_type IN \([^)]*'mn\.tension'[^)]*\) THEN 'tension'/);
    expect(s).not.toMatch(/'mn\.tension'\) THEN 'meta'/);
    expect(s).not.toMatch(/^\s*DROP\s+(TABLE|COLUMN)/im);
    expect(s).toMatch(/回滚/);
  });

  it('列与 042 一致（CREATE OR REPLACE 要求列名 / 顺序不变）', () => {
    const cols = (text: string) => {
      const body = text.slice(text.indexOf('CREATE OR REPLACE VIEW v_cross_axis_links'));
      const sel = body.slice(body.indexOf('SELECT t.workspace_id'), body.indexOf('FROM typed t'));
      return sel.split('\n').map((l) => l.trim().replace(/,$/, '').split(/\s+AS\s+/i).pop()!.replace(/^t\./, '').replace(/\(.*$/, '')).filter(Boolean);
    };
    const old = readFileSync(join(__dirname, '../../../src/modules/meeting-notes/migrations/042-l3-views.sql'), 'utf8');
    expect(cols(sql())).toEqual(cols(old));
  });

  it('已注册到 ensureMeetingNotesSchema 的 FILES', () => {
    const src = readFileSync(join(__dirname, '../../../src/db/ensureMeetingNotesSchema.ts'), 'utf8');
    expect(src).toContain("'045-cross-axis-tension-axis.sql'");
  });
});
