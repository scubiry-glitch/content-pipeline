// P6.18「问」Provider：挂在成员会议详情外壳上，管理抽屉开关、聚焦、回答者与对话。
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { meetingNotesApi } from '../../../api/meetingNotes';
import { MeetingAskContext, respondentKey, type AskFocus, type AskRespondentRef, type OpenAskOptions } from './askContext';
import { MeetingAskDrawer } from './MeetingAskDrawer';
import type { AskRespondentData } from './RespondentPicker';
import { useAskStream } from './useAskStream';

const DEFAULT_RESPONDENTS: AskRespondentRef[] = [{ kind: 'meeting', name: '本会' }];

export function MeetingAskProvider({ meetingId, meetingTitle, enabled, children }: {
  meetingId: string;
  meetingTitle: string;
  /** 演示数据 / 非法 id 时关闭，入口随之隐藏 */
  enabled: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState<AskFocus | null>(null);
  const [respondents, setRespondents] = useState<AskRespondentRef[]>(DEFAULT_RESPONDENTS);
  const [data, setData] = useState<AskRespondentData | null>(null);
  const [dataState, setDataState] = useState<{ loading: boolean; error: string | null }>({ loading: false, error: null });
  const stream = useAskStream(meetingId);

  const prevMeetingIdRef = useRef(meetingId);

  // 切会议时整体重置；首次挂载不重置，避免覆盖子组件挂载时发起的 openAsk
  useEffect(() => {
    if (prevMeetingIdRef.current === meetingId) return;
    prevMeetingIdRef.current = meetingId;
    setOpen(false); setFocus(null); setRespondents(DEFAULT_RESPONDENTS); setData(null); setDataState({ loading: false, error: null });
    stream.clear();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meetingId]);

  useEffect(() => {
    if (!open || data || dataState.loading || dataState.error) return;
    setDataState({ loading: true, error: null });
    meetingNotesApi.getAskRespondents(meetingId)
      .then((d) => { setData(d); setDataState({ loading: false, error: null }); })
      .catch((e) => setDataState({ loading: false, error: `候选人加载失败：${(e as Error).message}` }));
  }, [open, data, dataState.loading, dataState.error, meetingId]);

  // 预选的参会人补上展示名（入口常常只有 id）
  const named = useMemo(() => respondents.map((r) => {
    if (r.name || !data) return r;
    if (r.kind === 'participant') {
      const p = data.participants.find((x) => x.id === r.id || x.rawLabel === r.id || x.confirmedPersonId === r.id);
      return { ...r, name: p?.name ?? data.roster.find((x) => x.id === r.id)?.name };
    }
    if (r.kind === 'person') {
      const asParticipant = data.participants.find((p) => p.confirmedPersonId === r.personId);
      return { ...r, name: asParticipant?.name ?? data.roster.find((p) => p.id === r.personId)?.name };
    }
    if (r.kind === 'expert') return { ...r, name: data.experts.find((e) => e.id === r.expertId)?.name };
    return r;
  }), [respondents, data]);

  const openAsk = useCallback((opts?: OpenAskOptions) => {
    if (opts && 'focus' in opts) setFocus(opts.focus ?? null);
    if (opts?.respondents?.length) {
      const seen = new Set<string>();
      setRespondents(opts.respondents.filter((r) => {
        const k = respondentKey(r);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      }).slice(0, 4));
    }
    setOpen(true);
  }, []);

  const toggle = useCallback((r: AskRespondentRef) => {
    const k = respondentKey(r);
    setRespondents((prev) => (prev.some((x) => respondentKey(x) === k)
      ? prev.filter((x) => respondentKey(x) !== k)
      : prev.length >= 4 ? prev : [...prev, r]));
  }, []);

  const save = useCallback(async () => {
    const messages = stream.messages
      .filter((m) => !m.pending && !m.error)
      .map((m) => ({
        role: m.role,
        content: m.role === 'user' ? m.content : `**${m.respondentName ?? '回答'}${m.simulated ? '（模拟回答，非本人发言）' : ''}**\n\n${m.content}`,
      }));
    const names = Array.from(new Set(stream.messages.filter((m) => m.role === 'assistant').map((m) => `${m.respondentName}${m.simulated ? '（模拟）' : ''}`)));
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    try {
      const bearer = typeof localStorage !== 'undefined' ? localStorage.getItem('cp_bearer_token') : null;
      if (bearer) headers.Authorization = `Bearer ${bearer}`;
    } catch { /* ignore */ }
    const res = await fetch(`/api/v1/meeting-notes/meetings/${meetingId}/chat/save-to-wiki`, {
      method: 'POST', credentials: 'include', headers,
      body: JSON.stringify({ messages, meetingTitle, mode: 'expert', expertName: names.join('、') || '问' }),
    });
    const body = await res.json().catch(() => ({} as any));
    if (!res.ok || !body.ok) throw new Error(body.message || body.error || `HTTP ${res.status}`);
    return String(body.path ?? '');
  }, [stream.messages, meetingId, meetingTitle]);

  return (
    <MeetingAskContext.Provider value={enabled ? openAsk : null}>
      {children}
      {/* 抽屉渲染在 .meeting-proto 外层之外，套一层取得设计变量（display: contents 不影响布局） */}
      {enabled && (
        <div className="meeting-proto" style={{ display: 'contents' }}>
        <MeetingAskDrawer
          open={open} onClose={() => setOpen(false)}
          meetingId={meetingId} meetingTitle={meetingTitle}
          focus={focus} onClearFocus={() => setFocus(null)}
          respondents={named} onToggleRespondent={toggle}
          data={data} dataLoading={dataState.loading} dataError={dataState.error}
          messages={stream.messages} loading={stream.loading}
          onSend={(q) => void stream.send(q, named, focus)}
          onStop={stream.stop} onClear={stream.clear} onSave={save}
        />
        </div>
      )}
    </MeetingAskContext.Provider>
  );
}
