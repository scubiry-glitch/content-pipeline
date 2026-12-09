// 本期速览卡片投递：卡片在 PDF 正本送达后跟随推送；凭证回退共享飞书应用。
// 全部请求打在桩 fetch 上，不产生真实外呼。
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { issueCard, sendCard } from '../../src/modules/research-products/delivery.js';
import type { Run } from '../../src/modules/research-products/store.js';

const run = {
  workspace_id: '99wiki',
  product: 'credit-daily',
  kind: 'daily',
  issue_date: '2026-12-09',
  version: 1,
  input: { evidence: [{ id: '1' }, { id: '2' }] },
  result: {
    dateNote: '模拟日期注记',
    keyData: [{ label: '新签约笔数', value: '模拟 120 笔', evidenceId: '1' }],
    insights: [{ text: '模拟启示', evidenceIds: ['1'] }],
    sections: [{ title: '监管', items: [{ title: 'a', fact: 'f', interpretation: 'i', evidenceIds: ['1'] }] }],
    gaps: ['缺口一'],
  },
} as unknown as Run;

const originalEnv = { ...process.env };
const originalFetch = globalThis.fetch;

afterEach(() => {
  process.env = { ...originalEnv };
  globalThis.fetch = originalFetch;
});

afterAll(() => {
  process.env = originalEnv;
  globalThis.fetch = originalFetch;
});

describe('issueCard', () => {
  it('日报卡片带关键数、启示与备注，未配应用地址时不带按钮', () => {
    delete process.env.APP_PUBLIC_BASE_URL;
    delete process.env.APP_BASE_URL;
    const card = issueCard(run) as { card: { header: any; elements: any[] } };
    expect(card.card.header.title.content).toBe('99wiki · 日报 · 2026-12-09');
    const md = card.card.elements[0].text.content;
    expect(md).toContain('**新签约笔数**：模拟 120 笔');
    expect(card.card.elements.at(-1).tag).toBe('note');
    expect(card.card.elements.at(-1).elements[0].content).toContain('待核缺口 1 项');
    expect(card.card.elements.some((e) => e.tag === 'action')).toBe(false);
  });

  it('配置 APP_PUBLIC_BASE_URL 时卡片带打开入口按钮，选题单与专题按各自结构渲染', () => {
    process.env.APP_PUBLIC_BASE_URL = 'https://app.example.test/';
    const withButton = issueCard(run) as { card: { elements: any[] } };
    const action = withButton.card.elements.find((e) => e.tag === 'action');
    expect(action.actions[0].url).toBe('https://app.example.test/knowledge/research-products');

    const topics = issueCard({
      ...run,
      kind: 'topics',
      result: { topics: [{ tier: '加速趋势', title: '模拟选题' }], rejected: [{ title: 'r', reason: 'x' }] },
    }) as unknown as Run;
    expect((topics as any).card.elements[0].text.content).toContain('**加速趋势** 模拟选题');

    const study = issueCard({
      ...run,
      kind: 'study',
      result: { draft: { title: '模拟专题', summary: { text: '摘要文字' } }, reviews: [{}] },
    }) as unknown as Run;
    expect((study as any).card.elements[0].text.content).toContain('**模拟专题**');
  });

  it('result 为空时兜底一行提示，不抛错', () => {
    const empty = issueCard({ ...run, kind: 'study', result: {} }) as { card: { elements: any[] } };
    expect(empty.card.elements[0].text.content).toContain('PDF 归档');
  });

  it('传入工作区显示名时标题用它，不落 workspace_id（生产库为 UUID）', () => {
    const named = issueCard(run, '99wiki') as { card: { header: { title: { content: string } } } };
    expect(named.card.header.title.content).toBe('99wiki · 日报 · 2026-12-09');
    expect(named.card.header.title.content).not.toContain('workspace');
  });
});

describe('sendCard', () => {
  function stubFetch(calls: Array<{ url: string; body: any }>) {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
      return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tok', data: { message_id: 'om_card_1' } }), {
        status: 200,
      });
    }) as typeof fetch;
  }

  it('账号专属凭证优先于共享应用，并发出 interactive 卡片消息', async () => {
    process.env.RESEARCH_FEISHU_FIXTURE_APP_ID = 'acc_app';
    process.env.RESEARCH_FEISHU_FIXTURE_APP_SECRET = 'acc_sec';
    process.env.FEISHU_APP_ID = 'shared_app';
    process.env.FEISHU_APP_SECRET = 'shared_sec';
    const calls: Array<{ url: string; body: any }> = [];
    stubFetch(calls);
    const card = issueCard(run);
    const messageId = await sendCard({ account: 'fixture', chat: 'oc_x', id: 'rc1', card });
    expect(messageId).toBe('om_card_1');
    expect(calls[0].body.app_id).toBe('acc_app');
    expect(calls[1].url).toContain('/im/v1/messages');
    expect(calls[1].body.msg_type).toBe('interactive');
    expect(calls[1].body.receive_id).toBe('oc_x');
    expect(JSON.parse(calls[1].body.content).header.title.content).toBe('99wiki · 日报 · 2026-12-09');
  });

  it('未配置账号专属凭证时回退共享飞书应用', async () => {
    delete process.env.RESEARCH_FEISHU_FIXTURE_APP_ID;
    delete process.env.RESEARCH_FEISHU_FIXTURE_APP_SECRET;
    process.env.FEISHU_APP_ID = 'shared_app';
    process.env.FEISHU_APP_SECRET = 'shared_sec';
    const calls: Array<{ url: string; body: any }> = [];
    stubFetch(calls);
    await sendCard({ account: 'fixture', chat: 'oc_x', id: 'rc2', card: issueCard(run) });
    expect(calls[0].body.app_id).toBe('shared_app');
  });

  it('完全缺少凭证时拒绝且不外呼', async () => {
    delete process.env.RESEARCH_FEISHU_FIXTURE_APP_ID;
    delete process.env.RESEARCH_FEISHU_FIXTURE_APP_SECRET;
    delete process.env.FEISHU_APP_ID;
    delete process.env.FEISHU_APP_SECRET;
    delete process.env.LARK_APP_ID;
    delete process.env.LARK_APP_SECRET;
    const calls: Array<{ url: string; body: any }> = [];
    stubFetch(calls);
    await expect(sendCard({ account: 'fixture', chat: 'oc_x', id: 'rc3', card: issueCard(run) })).rejects.toThrow(
      /缺少飞书凭证/,
    );
    expect(calls).toHaveLength(0);
  });

  it('飞书拒绝（非 0 code）抛 FeishuRejection', async () => {
    process.env.FEISHU_APP_ID = 'shared_app';
    process.env.FEISHU_APP_SECRET = 'shared_sec';
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ code: 99991663, msg: 'token 无效' }), { status: 200 })) as typeof fetch;
    await expect(sendCard({ account: 'fixture', chat: 'oc_x', id: 'rc4', card: issueCard(run) })).rejects.toThrow(
      /飞书拒绝请求/,
    );
  });
});
