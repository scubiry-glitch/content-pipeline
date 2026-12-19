// P6.18「问」：向一位或多位回答者依次流式提问（POST /meetings/:id/ask/stream）。
// 每位回答者只带「用户问题 + 他自己的回答」作为历史，多人并排时互不串台。
import { useCallback, useRef, useState } from 'react';
import { SseStreamReader } from '../../../components/expert-chat/sseParser';
import { isSimulated, respondentKey, type AskFocus, type AskRespondentRef } from './askContext';

const API_BASE = '/api/v1/meeting-notes';

export interface AskMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  respondentKey?: string;
  respondentName?: string;
  simulated?: boolean;
  pending?: boolean;
  error?: boolean;
  focusTitle?: string;
}

let seq = 0;
const nextId = () => `ask-${Date.now()}-${++seq}`;

export function respondentLabel(r: AskRespondentRef): string {
  if (r.name) return r.name;
  return r.kind === 'meeting' ? '本会' : r.kind === 'expert' ? r.expertId : r.kind === 'person' ? '花名册人物' : r.id;
}

function toBody(r: AskRespondentRef) {
  switch (r.kind) {
    case 'meeting': return { kind: 'meeting' };
    case 'participant': return { kind: 'participant', id: r.id };
    case 'person': return { kind: 'person', personId: r.personId };
    case 'expert': return { kind: 'expert', expertId: r.expertId };
  }
}

/** 某位回答者可见的历史：所有用户问题 + 他本人完成的回答 */
export function historyFor(messages: AskMessage[], key: string) {
  return messages
    .filter((m) => !m.pending && !m.error && (m.role === 'user' || m.respondentKey === key))
    .map((m) => ({ role: m.role, content: m.content }));
}

function defaultAskHeaders(): Record<string, string> {
  try {
    const bearer = typeof localStorage !== 'undefined' ? localStorage.getItem('cp_bearer_token') : null;
    if (bearer) return { Authorization: `Bearer ${bearer}` };
  } catch { /* ignore */ }
  return {};
}

export function useAskStream(
  meetingId: string | undefined,
  interview?: { url: string; revision: string; headers: () => Record<string, string>; interruptedMessage?: string },
) {
  const [messages, setMessages] = useState<AskMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const messagesRef = useRef<AskMessage[]>([]);
  messagesRef.current = messages;

  const patch = (id: string, f: (m: AskMessage) => AskMessage) =>
    setMessages((prev) => prev.map((m) => (m.id === id ? f(m) : m)));

  const askOne = async (r: AskRespondentRef, question: string, focus: AskFocus | null, history: Array<{ role: string; content: string }>, signal: AbortSignal) => {
    const key = respondentKey(r);
    const id = nextId();
    setMessages((prev) => [...prev, {
      id, role: 'assistant', content: '', respondentKey: key, respondentName: respondentLabel(r), simulated: isSimulated(r), pending: true,
    }]);
    try {
      const res = await fetch(interview?.url ?? `${API_BASE}/meetings/${meetingId}/ask/stream`, {
        method: 'POST', signal, credentials: 'include',
        headers: { ...(interview ? interview.headers() : defaultAskHeaders()), 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify(interview ? { question, history, revision:interview.revision, confirmed:true } : { question, respondent: toBody(r), focus: focus ?? undefined, history }),
      });
      if (!res.ok || !res.body) {
        const b = await res.json().catch(() => ({} as any));
        throw new Error(b.message || `请求失败（${res.status}）`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const sse = new SseStreamReader();
      let failed: string | null = null;
      let doneFrame=false;
      const handle = (f: { event: string; data: any }) => {
        if (f.event === 'done') doneFrame=true;
        else if (f.event === 'content' && f.data?.delta) patch(id, (m) => ({ ...m, content: m.content + f.data.delta }));
        else if (f.event === 'meta' && f.data?.phase === 'respondent' && f.data.name) patch(id, (m) => ({ ...m, respondentName: String(f.data.name) }));
        else if (f.event === 'error') failed = String(f.data?.message ?? '出错了');
      };
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const f of sse.push(decoder.decode(value, { stream: true }))) handle(f as any);
      }
      for (const f of sse.flush()) handle(f as any);
      if (interview && !doneFrame && !failed) failed = interview.interruptedMessage ?? '访谈中断，请重试';
      patch(id, (m) => (failed && (interview || !m.content)
        ? { ...m, pending: false, error: true, content: failed! }
        : { ...m, pending: false, content: failed ? `${m.content}\n\n（中断：${failed}）` : m.content }));
    } catch (e) {
      const aborted = (e as Error).name === 'AbortError';
      patch(id, (m) => ({ ...m, pending: false, error: !!interview || !aborted || !m.content, content: m.content || (aborted ? '已停止' : (e as Error).message) }));
      if (aborted) throw e;
    }
  };

  const send = useCallback(async (question: string, respondents: AskRespondentRef[], focus: AskFocus | null) => {
    const q = question.trim();
    if (!meetingId || !q || respondents.length === 0 || abortRef.current) return;
    const before = messagesRef.current;
    setMessages((prev) => [...prev, { id: nextId(), role: 'user', content: q, focusTitle: focus?.title }]);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setLoading(true);
    try {
      // 依次问：本机 Claude CLI 有并发上限，并排回答按选择顺序出现
      for (const r of respondents) {
        await askOne(r, q, focus, historyFor(before, respondentKey(r)), ctrl.signal);
      }
    } catch { /* 停止 */ } finally {
      abortRef.current = null;
      setLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meetingId, interview?.url, interview?.revision]);

  const stop = useCallback(() => abortRef.current?.abort(), []);
  const clear = useCallback(() => { abortRef.current?.abort(); setMessages([]); }, []);

  return { messages, loading, send, stop, clear };
}
