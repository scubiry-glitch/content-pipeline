import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  buildMomentFeishuCard,
  isMomentPushWindow,
  momentPushClock,
  pushDailyMomentToFeishu,
} from '../../../src/modules/content-library/moments/dailyPush.js';

const ws = '35c6d155-da46-4630-a813-2b2f04f4f8a6';
const chatId = 'oc_3320bddf1f357562a18d3250d5331289';

describe('每日八点半信笺飞书推送（知识库助手）', () => {
  it('按北京时间判断 08:30 推送窗口，周末与工作日均生效', () => {
    // 2026-12-19 为周六；UTC 00:29 = 北京 08:29，UTC 00:30 = 北京 08:30，UTC 01:30 = 北京 09:30
    expect(momentPushClock(new Date('2026-12-19T00:30:00Z'))).toEqual({
      day: '2026-12-19',
      hour: 8,
      minute: 30,
      timeZone: 'Asia/Shanghai',
    });
    expect(isMomentPushWindow(new Date('2026-12-19T00:29:00Z'))).toBe(false);
    expect(isMomentPushWindow(new Date('2026-12-19T00:30:00Z'))).toBe(true);
    expect(isMomentPushWindow(new Date('2026-12-20T00:45:00Z'))).toBe(true); // 周日 08:45 北京时间
    expect(isMomentPushWindow(new Date('2026-12-19T01:30:00Z'))).toBe(false);
  });

  it('卡片展示新四分类名称，归一化康熙部首并生成原文与信笺集深链', () => {
    const card = buildMomentFeishuCard(
      {
        id: 'm-doc-1',
        kind: 'letter',
        sourceType: 'document',
        sourceId: 'asset-99',
        sourceTitle: '零售证伪与苏行零售重定位',
        sourceAt: '2026-09-28T00:00:00.000Z',
        title: '留待时间对账',
        quote: '证伪条件：2026年报⾏业⻛险与⻔槛回升⾄2%以上，则本⽂判断错。',
        body: '把今天的判断封存起来，走到验证节点再拆开对照。',
        turn: null,
      },
      {
        workspaceName: '99wiki',
        pushDay: '2026-12-15',
        appBaseUrl: 'https://mf.renos.life/',
        imageKey: 'img_v3_song_art',
      },
    );
    const raw = JSON.stringify(card);
    expect(raw).toContain('寄往日后｜留待时间对账');
    expect(raw).toContain('99wiki · 每日一笺 · 2026-12-15');
    expect(raw).toContain('证伪条件：2026年报行业风险与门槛回升至2%以上，则本文判断错。');
    expect(raw).not.toMatch(/[\u2e80-\u2fdf]/u);
    expect(raw).toContain('img_v3_song_art');
    expect(raw).toContain('https://mf.renos.life/assets/asset-99#moment=m-doc-1');
    expect(raw).toContain('https://mf.renos.life/home-preview/moments');
  });

  it('经外发门禁与账本防重，走飞书应用机器人发送卡片并记录 message_id', async () => {
    const candidate = {
      id: '11111111-1111-4111-8111-111111111111',
      kind: 'echo' as const,
      sourceType: 'meeting' as const,
      sourceId: '22222222-2222-4222-8222-222222222222',
      sourceTitle: '智能体支付研讨',
      confidentiality: 'internal',
      sourceAt: '2026-12-10T02:00:00.000Z',
      title: '立住的边界',
      quote: '机器可以执行，但不能成为责任终点。',
      body: '拿它去量眼下的事，哪一步最该守住分寸？',
      turn: 12,
      artMimeType: 'image/png',
      artImageData: Buffer.from('fakepng'),
    };
    const sqlLog: string[] = [];
    const db = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        sqlLog.push(sql);
        expect(params?.[0]).toBe(ws);
        if (sql.includes('FROM cl_moment_pushes') && sql.includes('push_day = $3')) {
          return { rows: [] };
        }
        if (sql.includes('FROM cl_moments c')) {
          return { rows: [candidate] };
        }
        if (sql.includes('INSERT INTO kernel_egress_audit')) {
          return { rows: [{ id: 'audit-1' }] };
        }
        if (sql.includes('INSERT INTO cl_moment_pushes')) {
          return { rows: [{ id: '33333333-3333-4333-8333-333333333333' }] };
        }
        if (sql.includes('UPDATE cl_moment_pushes')) {
          return { rows: [{ id: '33333333-3333-4333-8333-333333333333' }], rowCount: 1 };
        }
        return { rows: [] };
      }),
    };

    const fetchFn = vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.includes('/tenant_access_token/internal')) {
        return Response.json({ code: 0, tenant_access_token: 't-local-kb-bot' });
      }
      if (u.includes('/im/v1/images')) {
        return Response.json({ code: 0, data: { image_key: 'img_song_echo' } });
      }
      if (u.includes('/im/v1/messages')) {
        return Response.json({ code: 0, data: { message_id: 'om_daily_moment_1' } });
      }
      throw new Error('unexpected url ' + u);
    });

    const res = await pushDailyMomentToFeishu(db, {
      workspaceId: ws,
      workspaceName: '99wiki',
      chatId,
      appId: 'cli_kb_assistant',
      appSecret: 'sec_mock',
      now: new Date('2026-12-15T00:32:00Z'),
      appBaseUrl: 'https://mf.renos.life',
      fetchFn: fetchFn as unknown as typeof fetch,
      publishToOutbox: false,
    });

    expect(res.delivered).toBe(true);
    expect(res.messageId).toBe('om_daily_moment_1');
    expect(res.pushDay).toBe('2026-12-15');
    expect(fetchFn).toHaveBeenCalledTimes(3);

    const candidateSql = sqlLog.find((s) => s.includes('FROM cl_moments c'))!;
    expect(candidateSql).toContain('last_pushed');
    expect(candidateSql).toContain('m2.quote = c.quote');
    expect(candidateSql).toContain("a.confidentiality IN ('public', 'internal')");

    const msgCall = fetchFn.mock.calls.find(([u]) => String(u).includes('/im/v1/messages'))!;
    const msgBody = JSON.parse(String((msgCall[1] as RequestInit).body));
    expect(msgBody.receive_id).toBe(chatId);
    expect(msgBody.msg_type).toBe('interactive');
    expect(msgBody.content).toContain('江上回响｜立住的边界');
    expect(msgBody.content).toContain('img_song_echo');
    expect(msgBody.content).toContain('tab=transcript&turn=12');
  });

  it('当日已推送时幂等跳过，配图上传失败时降级为纯文字卡片仍成功送达', async () => {
    const fetchNoop = vi.fn();
    const alreadyDb = {
      query: vi.fn(async () => ({ rows: [{ state: 'sent', message_id: 'om_existing' }] })),
    };
    const skipped = await pushDailyMomentToFeishu(alreadyDb, {
      workspaceId: ws,
      chatId,
      appId: 'cli_kb_assistant',
      appSecret: 'sec_mock',
      now: new Date('2026-12-15T00:35:00Z'),
      fetchFn: fetchNoop as unknown as typeof fetch,
    });
    expect(skipped).toMatchObject({ delivered: false, skippedReason: 'already_pushed_today' });
    expect(fetchNoop).not.toHaveBeenCalled();

    // 配图上传失败降级测试
    const db2 = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('push_day = $3')) return { rows: [] };
        if (sql.includes('FROM cl_moments c')) {
          return {
            rows: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                kind: 'glimmer',
                sourceType: 'document',
                sourceId: 'doc-1',
                sourceTitle: '家庭树 PRD',
                confidentiality: 'public',
                sourceAt: null,
                title: '细处的一束光',
                quote: '一一在树旁（不抢戏但永远在）。',
                body: '真正让人记住的往往是这一处具体的落点。',
                turn: null,
                artMimeType: 'image/png',
                artImageData: Buffer.from('fakepng'),
              },
            ],
          };
        }
        if (sql.includes('kernel_egress_audit')) return { rows: [{ id: 'audit-2' }] };
        if (sql.includes('INSERT INTO cl_moment_pushes')) return { rows: [{ id: '44444444-4444-4444-8444-444444444444' }] };
        return { rows: [{ id: 'ok' }], rowCount: 1 };
      }),
    };
    const fetchFallback = vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.includes('/tenant_access_token')) return Response.json({ code: 0, tenant_access_token: 'tok' });
      if (u.includes('/im/v1/images')) return new Response('forbidden', { status: 403 });
      return Response.json({ code: 0, data: { message_id: 'om_text_only' } });
    });
    const ok = await pushDailyMomentToFeishu(db2, {
      workspaceId: ws,
      chatId,
      appId: 'cli_kb_assistant',
      appSecret: 'sec_mock',
      now: new Date('2026-12-15T00:35:00Z'),
      fetchFn: fetchFallback as unknown as typeof fetch,
      publishToOutbox: false,
    });
    expect(ok.delivered).toBe(true);
    expect(ok.messageId).toBe('om_text_only');
  });

  it('未缓存单卡配画时按该笺内容实时调用 Bella 生成专属宋画并落库上传', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGMQMgmrmLUHAAYnAmsO3tV6AAAAAElFTkSuQmCC';
    let savedPrompt = '';
    const db = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('FROM cl_moments c')) {
          return {
            rows: [
              {
                id: '55555555-5555-4555-8555-555555555555',
                kind: 'echo',
                sourceRevision: 'b'.repeat(64),
                sourceType: 'document',
                sourceId: 'doc-boundary',
                sourceTitle: '智能体支付的责任边界',
                confidentiality: 'public',
                sourceAt: null,
                title: '立住的边界',
                quote: '机器可以执行，但不能成为责任终点。',
                body: '拿它去量眼下的事，哪一步最该守住分寸？',
                turn: null,
                cardArtMimeType: null,
                cardArtImageData: null,
                artMimeType: null,
                artImageData: null,
              },
            ],
          };
        }
        if (sql.includes('FROM cl_moment_pushes')) return { rows: [] };
        if (sql.includes('FROM cl_moment_card_art')) return { rows: [] };
        if (sql.includes('INSERT INTO cl_moment_card_art')) {
          savedPrompt = String(params?.[3] ?? '');
          return { rows: [{ moment_id: '55555555-5555-4555-8555-555555555555' }] };
        }
        if (sql.includes('kernel_egress_audit')) return { rows: [{ id: 'audit-art' }] };
        if (sql.includes('INSERT INTO cl_moment_pushes')) return { rows: [{ id: '66666666-6666-4666-8666-666666666666' }] };
        return { rows: [{ id: 'ok' }], rowCount: 1 };
      }),
    };
    const artRenderer = {
      destination: 'https://bella-openapi.ke.com/v1/images/generations',
      render: vi.fn(async () => ({ mimeType: 'image/png' as const, data: png })),
    };
    const fetchFn = vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.includes('/tenant_access_token')) return Response.json({ code: 0, tenant_access_token: 'tok' });
      if (u.includes('/im/v1/images')) return Response.json({ code: 0, data: { image_key: 'img_bespoke_1' } });
      return Response.json({ code: 0, data: { message_id: 'om_bespoke_1' } });
    });

    const res = await pushDailyMomentToFeishu(db, {
      workspaceId: ws,
      chatId,
      appId: 'cli_kb_assistant',
      appSecret: 'sec_mock',
      artRenderer,
      fetchFn: fetchFn as unknown as typeof fetch,
      publishToOutbox: false,
    });

    expect(res.delivered).toBe(true);
    expect(artRenderer.render).toHaveBeenCalledTimes(1);
    expect(savedPrompt).toMatch(/印|界尺|齿轮/u);
    expect(JSON.stringify(res.card)).toContain('img_bespoke_1');
  });

  it('041-moment-pushes.sql 已纳入启动迁移并启用强制 RLS 与部分唯一索引', () => {
    const read = (p: string) => readFileSync(new URL('../../../src/' + p, import.meta.url), 'utf8');
    expect(read('db/ensureKnowledgeSchema.ts')).toContain('041-moment-pushes.sql');
    const sql = read('modules/content-library/migrations/041-moment-pushes.sql');
    expect(sql).toContain('ALTER TABLE cl_moment_pushes FORCE ROW LEVEL SECURITY');
    expect(sql).toContain('CREATE POLICY ws_isolation ON cl_moment_pushes');
    expect(sql).toContain("WHERE state IN ('sending', 'sent')");
  });
});

describe('日推候选策略（新内容优先 + 允许 internal 会议 + public 只发本版本模型稿）', () => {
  it('public 仍要求本版本模型稿，同时放行 internal 会议且保持 secret 排除', () => {
    const src = readFileSync(new URL('../../../src/modules/content-library/moments/dailyPush.ts', import.meta.url), 'utf8');
    expect(src).toContain("AND a.confidentiality IN ('public', 'internal')");
    expect(src).toContain("c.writing_state = 'written' AND c.writing_revision = c.source_revision");
    expect(src).toContain("m.id IS NOT NULL AND a.confidentiality = 'internal'");
  });

  it('按真实素材日期优先推近 7 天/30 天新内容，无新内容才翻旧笺，且 NULL 安全排序', () => {
    const src = readFileSync(new URL('../../../src/modules/content-library/moments/dailyPush.ts', import.meta.url), 'utf8');
    expect(src).toContain("a.metadata->'archive'->>'documentDate'");
    expect(src).toContain("<= now() + interval '1 day'");
    expect(src).toContain("interval '7 days'");
    expect(src).toContain("interval '30 days'");
    const orderIdx = src.lastIndexOf('ORDER BY');
    const orderSql = src.slice(orderIdx, src.indexOf('LIMIT 1', orderIdx));
    const recentIdx = orderSql.indexOf("interval '7 days'");
    const writtenIdx = orderSql.indexOf("c.writing_state IS NOT DISTINCT FROM 'written'");
    const kindRotateIdx = orderSql.indexOf('last_pushed');
    const createdAtIdx = orderSql.indexOf('c.created_at DESC');
    expect(recentIdx).toBeGreaterThan(-1);
    // 新内容梯队优先于模型稿标记；同一新鲜度梯队内优先模型稿，再轮换文体与素材日期
    expect(writtenIdx).toBeGreaterThan(recentIdx);
    expect(kindRotateIdx).toBeGreaterThan(writtenIdx);
    expect(createdAtIdx).toBeGreaterThan(kindRotateIdx);
    expect(orderSql).toContain('NULLS LAST');
  });

  it('internal 会议候选在 dryRun 模式下可通过外发门禁并展示真实来源日期', async () => {
    const db = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM cl_moments c')) {
          return {
            rows: [
              {
                id: '77777777-7777-4777-8777-777777777777',
                kind: 'highlight',
                sourceRevision: 'c'.repeat(64),
                sourceType: 'meeting',
                sourceId: 'mtg-internal-1',
                sourceTitle: '贵阳旅居落地推进会',
                confidentiality: 'internal',
                sourceAt: '2026-12-15T06:00:00.000Z',
                title: '先把标准立住',
                quote: '所有城市都先按这套闭环跑通，再谈差异化扩展。',
                body: '这句话把公共底座和城市差异划清了界线。',
                turn: 12,
                cardArtMimeType: null,
                cardArtImageData: null,
                artMimeType: null,
                artImageData: null,
              },
            ],
          };
        }
        if (sql.includes('kernel_egress_audit')) return { rows: [{ id: 'audit-internal-1' }] };
        return { rows: [] };
      }),
    };
    const res = await pushDailyMomentToFeishu(db, {
      workspaceId: ws,
      workspaceName: '公共事务线',
      chatId,
      dryRun: true,
      now: new Date('2026-12-16T00:35:00Z'),
    });
    expect(res.dryRun).toBe(true);
    expect(res.delivered).toBe(false);
    expect(res.momentId).toBe('77777777-7777-4777-8777-777777777777');
    expect(res.gate?.allowed).toBe(true);
    expect(JSON.stringify(res.card)).toContain('2026-12-15');
    expect(JSON.stringify(res.card)).toContain('贵阳旅居落地推进会');
  });
});
