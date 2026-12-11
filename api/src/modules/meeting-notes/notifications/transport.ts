export interface MeetingPush {
  meetingId: string; workspaceId: string; workspaceName: string; title: string; publicBaseUrl: string;
}
export function buildMeetingPush(input: MeetingPush) {
  const url = new URL('/meeting/open/' + encodeURIComponent(input.meetingId), input.publicBaseUrl);
  url.searchParams.set('workspaceId',input.workspaceId);
  return { msg_type: 'interactive', card: { config: { wide_screen_mode: true },
    header: { template: 'green', title: { tag: 'plain_text', content: '会议解析已完成' } },
    elements: [
      { tag: 'div', text: { tag: 'plain_text', content: input.title.slice(0,180) } },
      { tag: 'div', text: { tag: 'plain_text', content: '工作区：' + input.workspaceName } },
      { tag: 'action', actions: [{ tag: 'button', type: 'primary', text: { tag: 'plain_text', content: '查看会议内容详情' }, url: url.href }] },
      { tag: 'note', elements: [{ tag: 'plain_text', content: '登录后按工作区权限查看。' }] },
    ] } };
}
export type PushResult = { state: 'sent' | 'failed' | 'uncertain'; code: string | null };
/** Provider response text and credential URLs never become diagnostics. No automatic ambiguous retries. */
export async function sendFeishuPush(url: string, card: object, fetcher: typeof fetch = fetch): Promise<PushResult> {
  try {
    const response = await fetcher(url,{ method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(card),redirect:'error',signal:AbortSignal.timeout(10_000) });
    if (!response.ok) return { state:'failed',code:'FEISHU_HTTP_'+response.status };
    const body = await response.json() as { code?: unknown; StatusCode?: unknown };
    const code = body.code ?? body.StatusCode;
    return code === 0 ? { state:'sent',code:null } : { state:'failed',code:'FEISHU_CODE_'+(Number.isInteger(code)?code:'UNKNOWN') };
  } catch { return { state:'uncertain',code:'DELIVERY_UNCERTAIN' }; }
}
