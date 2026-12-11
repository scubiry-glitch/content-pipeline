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
  it('opens the published read-only share directly without workspace login when a share is supplied', () => {
    const json = JSON.stringify(buildMeetingPush({ meetingId: 'm1', workspaceId: 'w1', workspaceName: '工作区',
      title: '上线评审', publicBaseUrl: 'https://mf.renos.life', shareToken: '00000000-0000-4000-8000-000000000002' }));
    expect(json).toContain('/meeting/shared/00000000-0000-4000-8000-000000000002/detail/a');
    expect(json).not.toContain('/meeting/open/');
    expect(json).not.toContain('仅工作区成员');
    expect(json).toContain('免登录只读');
  });
  it('uses a clear title, workspace subtitle and one primary action in the v2 card', () => {
    const { card } = buildMeetingPush({ meetingId: 'm1', workspaceId: 'w1', workspaceName: '公共事务线',
      title: '2026-12-11 海湾旅居上线评审（逐字稿）', publicBaseUrl: 'https://mf.renos.life' });
    expect(card).toMatchObject({ schema: '2.0', header: {
      title: { tag: 'plain_text', content: '海湾旅居上线评审' },
      subtitle: { tag: 'plain_text', content: '公共事务线 · 会议纪要' },
    } });
    const buttons = (card as any).body.elements.filter((e: any) => e.tag === 'button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].behaviors).toEqual([{ type: 'open_url', default_url: 'https://mf.renos.life/meeting/open/m1?workspaceId=w1' }]);
    expect(JSON.stringify(card)).toContain('2026-12-11');
    expect(JSON.stringify(card)).toContain('逐字稿');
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
