// P6.18「问」抽屉：选回答者 → 提问 → 依次流式回答；模拟回答显著标注；#T 段号可跳原文。
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useIsMobile } from '../../../shared/useIsMobile';
import { isSimulated, respondentKey, type AskFocus, type AskRespondentRef } from './askContext';
import { linkAskCitations, type AskCitationTarget } from './askCitations';
import { RespondentPicker, type AskRespondentData } from './RespondentPicker';
import { respondentLabel, type AskMessage } from './useAskStream';

export interface MeetingAskDrawerProps {
  citations?: Readonly<Record<number, AskCitationTarget>>;
  interview?: {
    title?: string;
    placeholder?: string;
    tools: React.ReactNode;
    hint: string;
    onPreview?: () => void;
    canPreview?: boolean;
    limit: boolean;
    previewLabel?: string;
  };
  open: boolean;
  onClose: () => void;
  meetingId: string;
  meetingTitle: string;
  focus: AskFocus | null;
  onClearFocus: () => void;
  respondents: AskRespondentRef[];
  onToggleRespondent: (r: AskRespondentRef) => void;
  data: AskRespondentData | null;
  dataLoading: boolean;
  dataError: string | null;
  messages: AskMessage[];
  loading: boolean;
  onSend: (q: string) => void;
  onStop: () => void;
  onClear: () => void;
  onSave: () => Promise<string>;
}

function renderMarkdown(
  content: string,
  meetingId: string,
  citations: Readonly<Record<number, AskCitationTarget>> | undefined,
  onNavigate: (to: string) => void,
) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
      a: ({ href, children }) => (href?.startsWith('/')
        ? <a href={href} onClick={(e) => { e.preventDefault(); onNavigate(href); }} style={{ color: 'var(--accent, #c2410c)' }}>{children}</a>
        : <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>),
      p: ({ children }) => <p style={{ margin: '4px 0' }}>{children}</p>,
    }}>{linkAskCitations(content, { meetingId, citations })}</ReactMarkdown>
  );
}

function Answer({ m, meetingId, citations, onNavigate }: {
  m: AskMessage;
  meetingId: string;
  citations?: Readonly<Record<number, AskCitationTarget>>;
  onNavigate: (to: string) => void;
}) {
  return (
    <div style={{ alignSelf: 'stretch', border: '1px solid var(--line-2)', borderRadius: 8, background: m.error ? 'oklch(0.97 0.02 25)' : 'var(--paper-2)', padding: '10px 12px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, marginBottom: 4 }}>
        <strong style={{ color: 'var(--ink)' }}>{m.respondentName}</strong>
        {m.simulated && <span style={{ fontSize: 10.5, padding: '0 5px', borderRadius: 3, border: '1px dashed var(--ink-4)', color: 'var(--ink-3)' }}>模拟</span>}
        {m.pending && <span style={{ color: 'var(--ink-4)' }}>{m.content ? '回答中…' : '思考中…'}</span>}
      </div>
      <div className="mp-ask-md" style={{ fontSize: 13.5, lineHeight: 1.7, color: m.error ? 'var(--danger, #b91c1c)' : 'var(--ink-2)', overflowWrap: 'anywhere' }}>
        {renderMarkdown(m.content, meetingId, citations, onNavigate)}
      </div>
    </div>
  );
}

function kindTag(r: AskRespondentRef): string {
  return r.kind === 'meeting' ? '' : r.kind === 'expert' ? '专家' : '模拟';
}

export function MeetingAskDrawer(p: MeetingAskDrawerProps) {
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const [input, setInput] = useState('');
  const [picking, setPicking] = useState(false);
  const [saveState, setSaveState] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [p.messages]);
  useEffect(() => { if (!p.open) setPicking(false); }, [p.open]);

  if (!p.open) return null;
  const send = () => {
    const q = input.trim();
    if (!q || p.interview?.limit || p.loading || p.respondents.length === 0) return;
    p.onSend(q);
    setInput('');
    setPicking(false);
  };
  const go = (to: string) => { navigate(to); if (isMobile) p.onClose(); };
  const save = async () => {
    setSaveState('保存中…');
    try { setSaveState(`已存入知识库：${await p.onSave()}`); } catch (e) { setSaveState(`保存失败：${(e as Error).message}`); }
  };
  const hasAnswers = p.messages.some((m) => m.role === 'assistant' && !m.pending && !m.error);
  const btn = { padding: '4px 8px', fontSize: 12, borderRadius: 5, border: '1px solid var(--line)', background: 'var(--paper)', color: 'var(--ink-2)', cursor: 'pointer' } as const;

  return (
    <>
      {!isMobile && <div onClick={p.onClose} style={{ position: 'fixed', inset: 0, zIndex: 300, background: 'rgba(0,0,0,0.12)' }} />}
      <aside role="dialog" aria-label={p.interview ? (p.interview.title ?? 'AI 访谈') : '问'} style={{
        position: 'fixed', zIndex: 301, top: 0, bottom: 0, right: 0, width: isMobile ? '100%' : 480,
        background: 'var(--paper)', borderLeft: '1px solid var(--line)', boxShadow: '-12px 0 32px -18px rgba(0,0,0,0.3)',
        display: 'flex', flexDirection: 'column', fontFamily: 'var(--sans)', color: 'var(--ink)',
      }}>
        <header style={{ display: 'flex', alignItems: 'center', gap: 8, padding: isMobile ? '10px 12px' : '12px 16px', borderBottom: '1px solid var(--line-2)' }}>
          <div style={{ fontFamily: 'var(--serif)', fontStyle: 'italic', fontWeight: 600, fontSize: 20 }}>{p.interview ? (p.interview.title ?? 'AI 访谈') : '问'}</div>
          <div style={{ flex: 1, minWidth: 0, fontSize: 12, color: 'var(--ink-3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.meetingTitle}</div>
          {!p.interview && hasAnswers && <button type="button" onClick={() => void save()} style={btn} title="整段对话存入知识库（模拟回答会标注）">存入知识库</button>}
          {p.messages.length > 0 && !p.interview?.previewLabel && <button type="button" onClick={() => { p.onClear(); setSaveState(null); }} style={btn}>清空</button>}
          <button type="button" onClick={p.onClose} aria-label="关闭" style={{ ...btn, padding: '4px 9px' }}>✕</button>
        </header>

        {p.interview ? p.interview.tools : <div style={{ padding: isMobile ? '8px 12px' : '10px 16px', borderBottom: '1px solid var(--line-2)', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <span style={{ fontSize: 12, color: 'var(--ink-3)' }}>问</span>
            {p.respondents.map((r) => (
              <span key={respondentKey(r)} style={{
                display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 4px 2px 8px', borderRadius: 99, fontSize: 12.5,
                border: `1px ${isSimulated(r) ? 'dashed' : 'solid'} var(--line)`, background: 'var(--paper-2)',
              }}>
                {respondentLabel(r)}
                {kindTag(r) && <span style={{ fontSize: 10.5, color: 'var(--ink-4)' }}>{kindTag(r)}</span>}
                <button type="button" onClick={() => p.onToggleRespondent(r)} aria-label={`移除 ${respondentLabel(r)}`} style={{ border: 0, background: 'transparent', cursor: 'pointer', color: 'var(--ink-4)', fontSize: 12, padding: '0 3px' }}>✕</button>
              </span>
            ))}
            <button type="button" onClick={() => setPicking((v) => !v)} style={{ ...btn, borderStyle: 'dashed', borderRadius: 99 }}>
              {picking ? '收起' : '+ 添加回答者'}
            </button>
          </div>
          {picking && (
            <RespondentPicker data={p.data} loading={p.dataLoading} error={p.dataError} selected={p.respondents}
              onToggle={p.onToggleRespondent} onDone={() => setPicking(false)} />
          )}
          {p.focus && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '7px 10px', borderRadius: 6, background: 'var(--paper-2)', border: '1px solid var(--line-2)' }}>
              <div style={{ flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 1.5 }}>
                <span style={{ color: 'var(--ink-4)' }}>聚焦 · {p.focus.kind}：</span>
                <span style={{ color: 'var(--ink)' }}>{p.focus.title}</span>
                {p.focus.turns && p.focus.turns.length > 0 && (
                  <span style={{ color: 'var(--ink-4)' }}>（原文 {p.focus.turns.length} 段）</span>
                )}
              </div>
              <button type="button" onClick={p.onClearFocus} aria-label="取消聚焦" style={{ border: 0, background: 'transparent', cursor: 'pointer', color: 'var(--ink-4)' }}>✕</button>
            </div>
          )}
        </div>}

        <div ref={listRef} style={{ flex: 1, overflowY: 'auto', padding: isMobile ? '12px' : '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {!p.interview && p.messages.length === 0 && (
            <div style={{ fontSize: 13, color: 'var(--ink-3)', lineHeight: 1.7 }}>
              <p style={{ margin: '0 0 6px' }}>可以就整场会提问，也可以从议题、决策、张力、人物或原文旁的「问」按钮带着上下文进来。</p>
              <p style={{ margin: 0 }}>选多位回答者时，同一个问题会依次得到各自的回答，方便对照。参会人和花名册里的人是模拟回答，只依据他们的发言和历史记录。</p>
            </div>
          )}
          {p.messages.map((m) => (m.role === 'user' ? (
            <div key={m.id} style={{ alignSelf: 'flex-end', maxWidth: '88%' }}>
              {m.focusTitle && <div style={{ fontSize: 10.5, color: 'var(--ink-4)', textAlign: 'right', marginBottom: 2 }}>聚焦：{m.focusTitle}</div>}
              <div style={{ padding: '8px 12px', borderRadius: 10, background: 'var(--ink)', color: 'var(--paper)', fontSize: 13.5, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{m.content}</div>
            </div>
          ) : p.interview ? (
            <div key={m.id} style={{ overflowWrap: 'anywhere', lineHeight: 1.7 }} role={m.error ? 'alert' : undefined}>
              <strong>{m.respondentName}</strong>
              <div className="mp-ask-md" style={{ whiteSpace: 'pre-wrap' }}>
                {m.content ? renderMarkdown(m.content, p.meetingId, p.citations, go) : (m.pending ? '思考中…' : '')}
              </div>
            </div>
          ) : <Answer key={m.id} m={m} meetingId={p.meetingId} citations={p.citations} onNavigate={go} />))}
          {saveState && <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>{saveState}</div>}
        </div>

        <footer style={{ borderTop: '1px solid var(--line-2)', padding: isMobile ? '8px 12px 12px' : '10px 16px 14px' }}>
          {p.interview&&<div style={{marginBottom:8,fontSize:12}}>{p.interview.hint}</div>}
          <textarea disabled={p.interview?.limit} maxLength={p.interview?4000:undefined} value={input} onChange={(e) => setInput(e.target.value)} rows={isMobile ? 2 : 3}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }}
            placeholder={p.interview ? (p.interview.placeholder ?? '回答问题，或补充你想关注的业务范围…') : p.respondents.length ? `问${p.respondents.map(respondentLabel).join('、')}…` : '先添加回答者'}
            style={{ width: '100%', boxSizing: 'border-box', resize: 'none', padding: '8px 10px', fontSize: 14, lineHeight: 1.55, border: '1px solid var(--line)', borderRadius: 8, background: 'var(--paper)', color: 'var(--ink)', fontFamily: 'var(--sans)' }} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
            <span style={{ flex: 1, fontSize: 11, color: 'var(--ink-4)' }}>
              {p.respondents.length > 1 ? `将依次问 ${p.respondents.length} 位` : isMobile ? '' : '⌘/Ctrl + Enter 发送'}
            </span>
            {p.interview?.onPreview && <button type="button" style={btn} disabled={!p.interview.canPreview || p.loading || !!input.trim()} onClick={p.interview.onPreview}>{p.interview.previewLabel ?? '生成修改预览'}</button>}
            {p.loading
              ? <button type="button" onClick={p.onStop} style={btn}>停止</button>
              : <button type="button" onClick={send} disabled={p.interview?.limit || !input.trim() || p.respondents.length === 0} style={{
                  padding: '6px 16px', fontSize: 13, borderRadius: 6, border: 0, cursor: 'pointer', fontWeight: 600,
                  background: 'var(--accent, #c2410c)', color: '#fff', opacity: !input.trim() || p.respondents.length === 0 ? 0.45 : 1,
                }}>发送</button>}
          </div>
        </footer>
      </aside>
    </>
  );
}
