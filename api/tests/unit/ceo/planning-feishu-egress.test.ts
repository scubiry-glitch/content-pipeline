/**
 * ADR-006 P3.2 / P3.3 · 飞书每日推送与 Markdown 导出经由 kernel/egress 门禁单测
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';

const { resolveSessionMock } = vi.hoisted(() => ({
  resolveSessionMock: vi.fn(),
}));

vi.mock('../../../src/services/auth/sessions.js', () => ({
  SESSION_COOKIE_NAME: 'cp_session',
  resolveSession: resolveSessionMock,
}));

import { generatePlanningFromLedger } from '../../../src/modules/ceo/planning/generator.js';
import { pushDailyFocusToFeishu, buildFeishuDailyFocusCard, collectBundleEgressItems } from '../../../src/modules/ceo/planning/feishuPush.js';
import { dailyFocusReport } from '../../../src/modules/ceo/planning/dailyFocusReport.js';
import { EgressBlockedError } from '../../../src/kernel/egress/index.js';
import { createV1Routes } from '../../../src/routes/v1/index.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const NOW = '2026-12-07T02:00:00.000Z';
afterEach(()=>vi.unstubAllEnvs());

it('推送卡片展示服务端简报，重复引用保留最高密级',async()=>{
  const bundle=makeSecretBundle(), focus=bundle.dailyFocus[0];
  const dep={id:'same',type:'mn.commitment' as const,label:'样本',meetingId:null,personId:null};
  focus.dependencies=[{...dep,confidentiality:'secret'},{...dep,confidentiality:'public'}];
  const items=collectBundleEgressItems(bundle);
  expect(items.find(i=>i.id==='same')?.confidentiality).toBe('secret');
  expect(items.find(i=>i.id===focus.id)?.confidentiality).toBe('secret');
  const report=await dailyFocusReport(bundle);
  const card=JSON.stringify(buildFeishuDailyFocusCard(bundle,{report}));
  expect(card).toContain(report.headline);expect(card).toContain('中置信');
});

function makeSecretBundle() {
  return {
    ...generatePlanningFromLedger({
      nowIso: NOW,
      commitments: [
        {
          id: 'c-sec',
          text: '与核心 LP 沟通保密估值条款',
          owner_name: '林远',
          person_id: 'p1',
          meeting_id: 'm1',
          state: 'slipped',
          overdue_days: 3,
          source: 'staged',
          evidence_at: NOW,
          updated_at: NOW,
          display_state: 'ok',
          confidentiality: 'secret',
        },
      ],
      decisions: [],
      assumptions: [],
      attention: [],
    }),
    cached: false,
    dirty: false,
  };
}

describe('P3.3 · 飞书每日焦点卡片与外发门禁', () => {
  beforeEach(() => {
    vi.stubEnv('CEO_DAILY_PUSH_BINDINGS',JSON.stringify({[WS]:{sample:{webhookUrl:'https://open.feishu.cn/open-apis/bot/v2/hook/test'},chat:{chatId:'oc_90fe169394b698161ee561e9df226ff8'}}}));
    resolveSessionMock.mockReset();
    resolveSessionMock.mockResolvedValue({
      sessionId: 's1',
      expiresAt: new Date(Date.now() + 3600_000),
      user: { id: 'u1', email: 'ceo@example.com', name: 'CEO', isSuperAdmin: false, mustChangePassword: false },
      currentWorkspace: { id: WS, name: 'Default', slug: 'default', role: 'owner' },
      workspaces: [{ id: WS, name: 'Default', slug: 'default', role: 'owner' }],
    });
  });

  it('buildFeishuDailyFocusCard 生成飞书 interactive 卡片并含深度回链', () => {
    const card = buildFeishuDailyFocusCard(makeSecretBundle(), { appBaseUrl: 'https://atelier.local' });
    expect(card.msg_type).toBe('interactive');
    const serialized = JSON.stringify(card);
    expect(serialized).toContain('每日焦点 · 2026-12-07');
    expect(serialized).toContain('https://atelier.local/ceo/internal/ceo/planning');
  });

  it('含 secret 条目且未确认时拦截飞书推送（不触发 fetch），确认后正常推送', async () => {
    const dbQuery = vi.fn(async () => ({ rows: [{ id: 'aud-1' }], rowCount: 1 }));
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ code: 0 }), { status: 200 }));
    const bundle = makeSecretBundle();

    await expect(
      pushDailyFocusToFeishu(
        { query: dbQuery },
        {
          workspaceId: WS,
          bundle,
          webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test',
          actorId: 'ceo@example.com',
          fetchFn: fetchMock as any,
        },
      ),
    ).rejects.toBeInstanceOf(EgressBlockedError);
    expect(fetchMock).not.toHaveBeenCalled();

    const pushed = await pushDailyFocusToFeishu(
      { query: dbQuery },
      {
        workspaceId: WS,
        bundle,
        webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test',
        actorId: 'ceo@example.com',
        humanConfirmed: true,
        confirmedBy: 'ceo@example.com',
        fetchFn: fetchMock as any,
      },
    );
    expect(pushed.delivered).toBe(true);
    expect(pushed.httpStatus).toBe(200);
    expect(pushed.gate.decision).toBe('confirmed_allowed');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('支持通过飞书 Open API chat_id (oc_xxx) 换取 tenant_access_token 并发送交互卡片', async () => {
    const dbQuery = vi.fn(async () => ({ rows: [{ id: 'aud-chat' }], rowCount: 1 }));
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('tenant_access_token')) {
        return new Response(JSON.stringify({ code: 0, tenant_access_token: 't-mock-token' }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 0, data: { message_id: 'om_test_123' } }), { status: 200 });
    });

    const bundle = {
      ...generatePlanningFromLedger({
        nowIso: NOW,
        commitments: [
          {
            id: 'c-int',
            text: '整理周会纪要',
            owner_name: '陈默',
            person_id: 'p2',
            meeting_id: 'm1',
            state: 'slipped',
            overdue_days: 1,
            source: 'staged',
            evidence_at: NOW,
          updated_at: NOW,
            display_state: 'ok',
            confidentiality: 'internal',
          },
        ],
        decisions: [],
        assumptions: [],
        attention: [],
      }),
      cached: false,
      dirty: false,
    };

    const res = await pushDailyFocusToFeishu(
      { query: dbQuery },
      {
        workspaceId: WS,
        bundle,
        boundDestinationsOnly: true,
        chatId: 'oc_90fe169394b698161ee561e9df226ff8',
        appId: 'cli_test_app',
        appSecret: 'sec_test',
        actorId: 'ceo@example.com',
        fetchFn: fetchMock as any,
      },
    );

    expect(res.mode).toBe('chat_api');
    expect(res.delivered).toBe(true);
    expect(res.messageId).toBe('om_test_123');
    expect(res.destination).toBe('feishu:chat');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain('receive_id_type=chat_id');
  });

  it('支持 lark_cli 通道发送至 chat_id，且同样受 secret 外发门禁拦截', async () => {
    const dbQuery = vi.fn(async () => ({ rows: [{ id: 'aud-cli' }], rowCount: 1 }));
    const runner = vi.fn(async () => ({ messageId: 'om_cli_999' }));
    const bundle = makeSecretBundle();

    await expect(
      pushDailyFocusToFeishu(
        { query: dbQuery },
        {
          workspaceId: WS,
          bundle,
          chatId: 'oc_90fe169394b698161ee561e9df226ff8',
          useLarkCli: true,
          larkCliRunner: runner,
        },
      ),
    ).rejects.toBeInstanceOf(EgressBlockedError);
    expect(runner).not.toHaveBeenCalled();

    const ok = await pushDailyFocusToFeishu(
      { query: dbQuery },
      {
        workspaceId: WS,
        bundle,
        chatId: 'oc_90fe169394b698161ee561e9df226ff8',
        useLarkCli: true,
        humanConfirmed: true,
        confirmedBy: 'ceo@example.com',
        larkCliRunner: runner,
      },
    );
    expect(ok.mode).toBe('lark_cli');
    expect(ok.delivered).toBe(true);
    expect(ok.messageId).toBe('om_cli_999');
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it('HTTP POST /api/v1/ceo/planning/export 对未确认 secret 返回 403，确认后返回 200 Markdown', async () => {
    const dbQuery = vi.fn(async (sql: string) => {
      if (sql.includes('FROM v_commitment_ledger')) {
        return {
          rows: [
            {
              id: 'c-sec',
              text: '保密项目交付',
              owner_name: '林远',
              person_id: 'p1',
              meeting_id: 'm1',
              state: 'slipped',
              overdue_days: 2,
              unowned: false,
              source: 'staged',
              evidence_at: new Date().toISOString(),
              updated_at: NOW,
              display_state: 'ok',
              proposed_relation_count: 0,
              confidentiality: 'secret',
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes('INSERT INTO kernel_egress_audit')) {
        return { rows: [{ id: 'aud-http' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const app = Fastify();
    await app.register(cookie);
    await app.register(createV1Routes({ dbQuery }), { prefix: '/api/v1' });

    const blocked = await app.inject({
      method: 'POST',
      url: '/api/v1/ceo/planning/export',
      headers: { authorization: 'Bearer tok' },
      payload: {},
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe('EGRESS_SECRET_CONFIRMATION_REQUIRED');

    const ok = await app.inject({
      method: 'POST',
      url: '/api/v1/ceo/planning/export',
      headers: { authorization: 'Bearer tok' },
      payload: { humanConfirmed: true, confirmationReason: 'CEO 复盘确认' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().markdown).toContain('每周复盘草稿');
    expect(ok.json().gate.decision).toBe('confirmed_allowed');
  });
});
