import { describe, expect, it, vi } from 'vitest';
import { parsePushInput, publicPushSettings } from '../../../src/modules/meeting-notes/notifications/settings.js';
import { buildMeetingPush, sendFeishuPush } from '../../../src/modules/meeting-notes/notifications/transport.js';

const hook = 'https://open.feishu.cn/open-apis/bot/v2/hook/00000000-0000-4000-8000-000000000001';
describe('workspace meeting notifications', () => {
  it('accepts an explicit Feishu destination and rejects SSRF or credential URLs', () => {
    expect(parsePushInput({ revision: 0, enabled: true, webhookUrl: hook, label: '会议通知', publicBaseUrl: 'https://mf.renos.life' }).webhookUrl).toBe(hook);
    for (const webhookUrl of ['http://127.0.0.1/hook', hook + '?secret=x', hook.replace('open.feishu.cn', 'open.feishu.cn.evil.test'), hook.replace('https://', 'https://user:pass@')]) {
      expect(() => parsePushInput({ revision: 0, enabled: true, webhookUrl, label: '通知', publicBaseUrl: 'https://mf.renos.life' })).toThrow();
    }
  });
  it('never returns the webhook token in the workspace configuration view', () => {
    const view = publicPushSettings({ workspace_id: 'w', enabled: true, revision: 2, webhook_url: hook, label: '会议通知', public_base_url: 'https://mf.renos.life' });
    expect(view).toMatchObject({ enabled: true, configured: true, revision: 2 });
    expect(JSON.stringify(view)).not.toContain('00000000-0000-4000-8000-000000000001');
  });
  it('links to the member-only workspace entry and sends no transcript or public share token', () => {
    const card = buildMeetingPush({ meetingId: 'm1', workspaceId: 'w1', workspaceName: '公共事务线', title: '项目评审', publicBaseUrl: 'https://mf.renos.life/' });
    const json = JSON.stringify(card);
    expect(json).toContain('/meeting/open/m1?workspaceId=w1');
    expect(json).toContain('查看会议内容详情');
    expect(json).not.toContain('/meeting/shared/');
    expect(json).not.toContain('transcript');
  });
  it('requires Feishu success code even when HTTP succeeds', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 19021, msg: 'private diagnostic' }), { status: 200 }));
    await expect(sendFeishuPush(hook, {}, fetcher)).resolves.toEqual({ state: 'failed', code: 'FEISHU_CODE_19021' });
  });
  it('records provider acceptance, and never follows redirects', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 0 }), { status: 200 }));
    await expect(sendFeishuPush(hook, {}, fetcher)).resolves.toEqual({ state: 'sent', code: null });
    expect(fetcher.mock.calls[0][1].redirect).toBe('error');
  });
  it('keeps an ambiguous timeout uncertain so it is not automatically sent twice', async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error('secret URL must not escape'));
    await expect(sendFeishuPush(hook, {}, fetcher)).resolves.toEqual({ state: 'uncertain', code: 'DELIVERY_UNCERTAIN' });
  });
});
