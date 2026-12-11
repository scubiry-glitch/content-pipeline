import { cardSummaryElements } from './cardSummary.js';

export interface MeetingPush {
  meetingId: string; workspaceId: string; workspaceName: string; title: string; publicBaseUrl: string;
  analysis?: unknown; qualityGate?: unknown;
  shareToken?: string;
}
export function buildMeetingPush(input: MeetingPush) {
  const url = new URL(input.shareToken ? '/meeting/shared/' + encodeURIComponent(input.shareToken) + '/detail/a'
    : '/meeting/open/' + encodeURIComponent(input.meetingId), input.publicBaseUrl);
  if (!input.shareToken) url.searchParams.set('workspaceId',input.workspaceId);
  const fullTitle = input.title.trim() || '会议纪要';
  const date = /^(\d{4}-\d{2}-\d{2})\s+/u.exec(fullTitle)?.[1];
  const variant = /[（(]((?:完整)?逐字稿(?:[^）)]*)?|转写原文版|纪要(?:[^）)]*)?|整理版(?:[^）)]*)?)[）)]$/u.exec(fullTitle)?.[1];
  // Reposition provenance as secondary text; the stored page title remains the source of truth.
  const topic = fullTitle.replace(/^\d{4}-\d{2}-\d{2}\s+/u, '');
  const heading = (variant ? topic.slice(0, -variant.length - 2) : topic).trim() || '会议纪要';
  return { msg_type: 'interactive', card: { schema: '2.0',
    config: { update_multi: true, summary: { content: '会议纪要 · ' + fullTitle.slice(0,180) } },
    header: { template: 'blue', padding: '16px 20px 12px 20px',
      title: { tag: 'plain_text', content: [...heading].slice(0,180).join('') },
      subtitle: { tag: 'plain_text', content: input.workspaceName + ' · 会议纪要' } },
    body: { padding: '16px 20px 16px 20px', vertical_spacing: '12px', elements: [
      { tag: 'div', text: { tag: 'plain_text', content: [date, variant, '已解析'].filter(Boolean).join('  ·  '), text_size: 'notation', text_color: 'grey' } },
      ...cardSummaryElements(input.analysis, input.qualityGate),
      { tag: 'button', type: 'primary_filled', width: 'fill', size: 'large',
        text: { tag: 'plain_text', content: '查看会议内容详情' }, behaviors: [{ type: 'open_url', default_url: url.href }] },
      { tag: 'div', text: { tag: 'plain_text', content: input.shareToken ? '免登录只读分享 · 仅本场会议' : '仅工作区成员可查看', text_size: 'notation', text_color: 'grey' } },
    ] } } };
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
