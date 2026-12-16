import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { momentRoutes } from '../../../src/modules/content-library/moments/router.js';
import { loadMomentSources, momentRulesVersion, revision } from '../../../src/modules/content-library/moments/sources.js';
import { listMomentArchive, listMoments, saveMoment } from '../../../src/modules/content-library/moments/repository.js';
import type { MomentDraft, MomentSource } from '../../../src/modules/content-library/moments/types.js';

const { query, briefs } = vi.hoisted(() => ({ query: vi.fn(), briefs: vi.fn() }));
const ws = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
vi.mock('../../../src/modules/meeting-notes/index.js', () => ({ getMeetingTopicBriefs: briefs }));
vi.mock('../../../src/middleware/auth.js', () => ({
  authenticate: async (req: { auth?: unknown; headers: Record<string, string> }) => {
    if (req.headers['x-workspace']) req.auth = { workspace: { id: req.headers['x-workspace'] } };
  },
}));
vi.mock('../../../src/kernel/workspace/index.js', () => ({
  withWorkspaceTx: async (workspace: string, run: (db: unknown) => unknown) => {
    expect(workspace).toBe(ws);
    return run({ query });
  },
}));

const draft: MomentDraft = {
  kind: 'glimmer', title: '有人记得这句话', quote: '我想把今天这段话留下来。', body: '这句话值得在下次讨论时再听一遍。', turn: 2,
};
const source: MomentSource = {
  sourceId: 'm1', sourceType: 'meeting', sourceTitle: '小组讨论', sourceAt: null,
  sourceRevision: 'a'.repeat(64), passages: [{ text: draft.quote, turn: 2 }],
};

describe('时刻取材与保存', () => {
  it('取本工作区最新的未处理来源，只采用已核验原文，保留没有证据的来源供持久跳过', async () => {
    const db = { query: vi.fn().mockResolvedValue({ rows: [
      source,
      { ...source, sourceType: 'document', sourceId: 'd1', points: [{ text: '纸上的一段原话。' }] },
      { ...source, sourceType: 'document', sourceId: 'd2', points: [] },
    ] }) };
    briefs.mockResolvedValue({ topics: [{ sourceEvidence: [{ turn: 2, quote: draft.quote }, { turn: 2, quote: draft.quote }] }] });
    const result = await loadMomentSources(db, ws, 3);
    expect(briefs).toHaveBeenCalledWith(db, ws, 'm1', 'workspace');
    expect(result.map(r => r.passages)).toEqual([source.passages, [{ text: '纸上的一段原话。', turn: null }], []]);
    expect(db.query.mock.calls[0][1]).toEqual([ws, 3]);
    expect(db.query.mock.calls[0][0]).toMatch(/NOT EXISTS[\s\S]+source_revision/);
    expect(db.query.mock.calls[0][0]).toContain('strpos(a.content');
  });

  it('拒绝改写、错引与缺少来源版本的摘句', async () => {
    const db = { query: vi.fn() };
    for (const invalid of [{ ...draft, turn: 3 }, { ...draft, quote: '这句话并不存在于原文。' }]) {
      await expect(saveMoment(db, ws, source, invalid)).rejects.toThrow();
    }
    await expect(saveMoment(db, ws, { ...source, sourceRevision: undefined }, draft)).rejects.toThrow();
    expect(db.query).not.toHaveBeenCalled();
  });

  it('文档除前五行要点外扫描正文高信号段落，剔除表格代码块且保持原文子串可核验', async () => {
    const fullContent = [
      '# 封面标题',
      '2026 年半年度报告',
      '| 指标 | 数值 |',
      '| --- | --- |',
      '```ts',
      'const skip = true;',
      '```',
      '机器可以执行，但不能成为责任终点。银行不是对话入口，而是受约束的资金授权层。',
    ].join('\n');
    const row = {
      ...source,
      sourceType: 'document',
      sourceId: 'd-full',
      points: [{ text: '2026 年半年度报告' }],
      content: fullContent,
    };
    const result = await loadMomentSources({ query: async () => ({ rows: [row] }) }, ws, 1);
    expect(result[0].passages.some(p => p.text.includes('机器可以执行，但不能成为责任终点。'))).toBe(true);
    expect(result[0].passages.every(p => fullContent.includes(p.text))).toBe(true);
    expect(result[0].passages.some(p => p.text.includes('const skip'))).toBe(false);
  });

  it('摘录规则版本计入来源修订号，规则升级后已检查过的材料会重新选取', async () => {
    expect(momentRulesVersion).toMatch(/^moments-rules-\d+$/u);
    expect(revision).toContain(momentRulesVersion);
    const own = vi.fn().mockResolvedValue({ rows: [] });
    await loadMomentSources({ query: own }, ws, 1);
    const [sql] = own.mock.calls.at(-1) as [string];
    // 修订号哈希的输入数组以规则版本开头，后续字段不变。
    expect(sql).toContain(`jsonb_build_array(
  '${momentRulesVersion}', a.title, a.confidentiality`);
  });

  it('列表与信笺目录读取时同句只显示最新一张，图片读取不做此过滤', async () => {
    const own = vi.fn().mockResolvedValue({ rows: [] });
    await listMoments({ query: own }, ws);
    await listMomentArchive({ query: own }, ws, {});
    for (const [sql] of own.mock.calls as [string][]) {
      expect(sql.replace(/\s+/gu, ' ')).toContain('cl_moments d WHERE d.workspace_id = c.workspace_id AND d.quote = c.quote AND d.kind IS NOT NULL AND d.created_at > c.created_at)');
    }
    expect(own).toHaveBeenCalledTimes(2);
  });

  it('兼容返回 ISO 字符串的数据库适配器', async () => {
    const sourceAt = '2026-12-04T01:04:00.000Z';
    const row = { ...source, sourceType: 'document', sourceAt, points: [] };
    const result = await loadMomentSources({ query: async () => ({ rows: [row] }) }, ws, 1);
    expect(result[0].sourceAt).toEqual(sourceAt);
  });

  it('补充原文锚定发言中的细节，排除议题总结、重复句和被预览上限截断的尾句', async () => {
    const detail = '坐下时，窗外的光落在桌子中央。';
    const clipped = (detail + '甲'.repeat(250)).slice(0, 240);
    briefs.mockResolvedValueOnce({
      topics: [{ summary: '无原话的概括', sourceEvidence: [{ turn: 2, quote: draft.quote }] }],
      sourceTurnPreviews: { 2: draft.quote, 8: clipped },
    });
    const result = await loadMomentSources({ query: async () => ({ rows: [source] }) }, ws, 1);
    expect(result[0].passages).toEqual([...source.passages, { text: detail, turn: 8 }]);
  });

  it('同一来源只有一张卡片，跳过也会记住修订，仅在版本改变时更新', async () => {
    const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    await saveMoment(db, ws, source, draft);
    await saveMoment(db, ws, source, null);
    expect(db.query.mock.calls[0][1]).toContain(draft.quote);
    expect(db.query.mock.calls[1][1]).not.toContain(draft.quote);
    for (const [sql, args] of db.query.mock.calls) {
      expect(args[0]).toBe(ws);
      expect(args).toContain(source.sourceRevision);
      expect(sql).toMatch(/ON CONFLICT\s*\(workspace_id,\s*source_type,\s*source_id\)/);
      expect(sql).toContain('cl_moments.source_revision <> EXCLUDED.source_revision');
    }
  });

  it('来源修订变化覆盖卡片时同步清空旧写作状态与租约，防止规则稿伪装已写', async () => {
    const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    await saveMoment(db, ws, source, draft);
    const [sql] = db.query.mock.calls[0] as [string];
    const updateClause = sql.slice(sql.indexOf('DO UPDATE SET'));
    expect(updateClause).toContain('writing_revision = NULL');
    expect(updateClause).toContain('writing_catalog = NULL');
    expect(updateClause).toContain('writing_state = NULL');
    expect(updateClause).toContain('writing_lease = NULL');
    expect(updateClause).toContain('writing_attempts = 0');
    expect(updateClause).toContain('writing_due_at = NULL');
  });

  it('两张表在启动迁移中登记且强制隔离，允许首次出图前尚无图片', () => {
    const name = '037-moments.sql';
    const read = (path: string) => readFileSync(new URL('../../../src/' + path, import.meta.url), 'utf8');
    expect(read('db/ensureKnowledgeSchema.ts')).toContain(name);
    const sql = read('modules/content-library/migrations/' + name);
    for (const table of ['cl_moments', 'cl_moment_art']) {
      expect(sql).toContain('ALTER TABLE ' + table + ' FORCE ROW LEVEL SECURITY');
      expect(sql).toContain('CREATE POLICY ws_isolation ON ' + table);
    }
    expect(sql).toContain('image_data IS NULL AND mime_type IS NULL');
  });
});

describe('时刻只读接口', () => {
  const app = Fastify();
  app.register(momentRoutes, { prefix: '/api/v1/moments' });
  const get = (suffix = '', workspace = ws) => app.inject({
    url: '/api/v1/moments' + suffix, headers: { 'x-workspace': workspace },
  });

  it('拒绝无工作区、跨工作区与不配对的来源参数', async () => {
    expect((await get('', '')).statusCode).toBe(403);
    expect((await get('?workspaceId=' + id)).statusCode).toBe(403);
    for (const suffix of ['?sourceType=meeting', '?sourceId=m1', '?sourceType=other&sourceId=m1', '/bad/image']) {
      expect((await get(suffix)).statusCode).toBe(400);
    }
    expect(query).not.toHaveBeenCalled();
  });

  it('仅信笺目录接受分页。拒绝错工作区、错文体、无效日期和来源混用', async () => {
    const calls = query.mock.calls.length;
    const cursor = [ws, 'echo', '2026-12-01T10:00:00.123456Z', id].join('~');
    const url = '?view=archive&kind=echo&cursor=';
    for (const invalid of [
      '?cursor=' + cursor, '?kind=echo', '?view=other', '?view=archive&kind=bad',
      '?view=archive&sourceType=meeting&sourceId=a', '?view=archive&limit=50', url,
      url + cursor.replace(ws, id), url + cursor.replace('echo', 'letter'),
      url + cursor.replace('12-01', '02-31'), url + cursor.replace('123456', '123'),
      url + cursor.replace(id, 'bad'), url + cursor + '~tail', url + cursor + '&cursor=' + cursor,
    ]) expect((await get(invalid)).statusCode, invalid).toBe(400);
    expect((await get('?view=archive&workspaceId=' + id)).statusCode).toBe(403);
    expect(query.mock.calls).toHaveLength(calls);
  });

  it('按文体读取所有符合条件的信笺，使用最后一张的微秒时间和编号继续', async () => {
    const cursorAt = '2026-12-01T10:00:00.123456Z';
    const rows = Array.from({ length: 25 }, (_, i) => ({
      ...draft, id: 'bbbbbbbb-bbbb-4bbb-8bbb-' + String(i).padStart(12, '0'),
      kind: 'echo', createdAt: new Date(cursorAt), cursorAt, sourceAt: null,
    }));
    query.mockResolvedValueOnce({ rows }).mockResolvedValueOnce({ rows: rows.slice(24) });
    const url = '?view=archive&kind=echo';
    const first = await get(url);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.json().items).toHaveLength(24);
    expect(first.json().items[0]).not.toHaveProperty('cursorAt');
    expect(first.json().meta).toBeTruthy();
    const next = first.json().nextCursor;
    expect(next).toBe([ws, 'echo', cursorAt, rows[23].id].join('~'));
    const second = await get(url + '&cursor=' + encodeURIComponent(next));
    expect(second.json()).toMatchObject({ items: [{ id: rows[24].id }], nextCursor: null });
    const [sql, args] = query.mock.calls.at(-1)!;
    expect(args).toEqual([ws, 'echo', cursorAt, rows[23].id]);
    expect(sql).toContain('c.workspace_id = $1');
    expect(sql).toContain('c.source_revision');
    expect(sql).toContain('a.is_hidden IS NOT TRUE');
    expect(sql).toContain('c.kind = $2');
    expect(sql).toContain('c.id > $4::uuid');
    expect(sql).toContain('LIMIT 25');
  });

  it('不缓存列表，指定来源时显式过滤，空列表带标准 meta', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    const response = await get('?sourceType=meeting&sourceId=m1');
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({ items: [], meta: { display_state: 'empty' } });
    expect(query.mock.calls.at(-1)?.[1]).toEqual([ws, 'meeting', 'm1']);
  });

  it('列表和配图都校验实时来源、版本与画作的工作区，图片按需返回', async () => {
    const createdAt = new Date('2026-12-12T01:02:03Z');
    query.mockResolvedValueOnce({ rows: [{ id, ...draft, sourceType: 'meeting', sourceId: 'm1', sourceAt: createdAt.toISOString(),
      sourceTitle: '小组讨论', createdAt: createdAt.toISOString(), hasImage: true }] });
    expect((await get()).json()).toMatchObject({ items: [{ id, ...draft, hasImage: true, sourceAt: createdAt.toISOString() }], meta: { freshness: createdAt.toISOString() } });
    query.mockResolvedValueOnce({ rows: [{ mime_type: 'image/png', image_data: Buffer.from('image'), created_at: createdAt }] });
    const art = await get('/' + id + '/image');
    expect(art.headers['cache-control']).toBe('no-store');
    expect(art.json()).toMatchObject({ image: { mimeType: 'image/png', data: 'aW1hZ2U=' }, meta: { freshness: createdAt.toISOString() } });
    for (const [sql, args] of query.mock.calls.slice(-2)) {
      expect(args[0]).toBe(ws);
      expect(sql).toContain('a.is_deleted IS NOT TRUE');
      expect(sql).toContain('a.is_hidden IS NOT TRUE');
      expect(sql).toContain("a.confidentiality = 'public'");
      expect(sql).toContain('source_revision');
      expect(sql).toContain('art.workspace_id = c.workspace_id');
    }
    query.mockResolvedValueOnce({ rows: [] });
    expect((await get('/' + id + '/image')).json()).toMatchObject({ image: null, meta: { display_state: 'empty' } });
  });
});
