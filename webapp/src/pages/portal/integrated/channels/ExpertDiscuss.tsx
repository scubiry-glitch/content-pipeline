import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import client from '../../../../api/client';
import { SseStreamReader } from '../../../../components/expert-chat/sseParser';
import { Seal, type RosterExpert } from './ExpertDeskCards';
import type { DiscussTarget } from './discussTarget';

// 研讨抽屉：「问」的多轮版。第 1 轮各自判断，第 2 轮交叉质疑，第 3 轮主理人归纳。
// 后端 POST /meeting-notes/discuss/stream 逐位流式返回，每位回答结束即存档。

export type DeskDiscussion = {
  id: string; topic: string; origin: string; meeting: string | null; meetingId: string | null;
  lead: string | null; state: string; synthesis: string | null; names: string[]; date: string | null;
};
type Turn = { round: number; name: string; simulated: boolean; text: string; pending: boolean; error?: string };
type Phase = 'idle' | 'running' | 'done' | 'stopped' | 'failed';
type Frame = { event: string; data: Record<string, unknown> | null };

export const ROUND_LABEL: Record<number, string> = { 1: '第一轮 · 各自判断', 2: '第二轮 · 交叉质疑', 3: '主理人归纳' };
const ROUND_CHOICES = [[1, '只各自回答'], [2, '加交叉质疑'], [3, '加主理人归纳']] as const;
const END_LABEL: Record<string, string> = { done: '研讨已完成，已存入研讨记录。', stopped: '已停止，已完成的回答已存档。', failed: '这次没有得到回答。' };

export function useDiscussStream() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const patchLast = (f: (t: Turn) => Turn) => setTurns(ts => ts.length ? [...ts.slice(0, -1), f(ts[ts.length - 1])] : ts);

  function handle(f: Frame) {
    const d = f.data ?? {};
    if (f.event === 'meta' && d.phase === 'respondent') {
      setTurns(ts => [...ts, { round: Number(d.round) || 1, name: String(d.name ?? ''), simulated: d.simulated === true, text: '', pending: true }]);
    } else if (f.event === 'content' && typeof d.delta === 'string') {
      const delta = d.delta;
      patchLast(t => ({ ...t, text: t.text + delta }));
    } else if (f.event === 'error') {
      const message = String(d.message ?? '出错了');
      if (d.round) patchLast(t => ({ ...t, error: message })); else setError(message);
    } else if (f.event === 'turn') patchLast(t => ({ ...t, pending: false }));
    else if (f.event === 'done') setPhase((d.state as Phase) || 'done');
  }

  async function start(body: object) {
    if (abort.current) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setTurns([]); setError(null); setPhase('running');
    try {
      const res = await fetch('/api/v1/meeting-notes/discuss/stream', {
        method: 'POST', signal: ctrl.signal, credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify(body),
      });
      if (!res.ok || !res.body) {
        const b = await res.json().catch(() => ({} as { message?: string }));
        throw Error(b.message || `请求失败（${res.status}）`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const sse = new SseStreamReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const f of sse.push(decoder.decode(value, { stream: true }))) handle(f as Frame);
      }
      for (const f of sse.flush()) handle(f as Frame);
      setPhase(p => (p === 'running' ? 'done' : p));
    } catch (e) {
      if ((e as Error).name === 'AbortError') setPhase('stopped');
      else { setError((e as Error).message); setPhase('failed'); }
      setTurns(ts => ts.map(t => ({ ...t, pending: false })));
    } finally {
      abort.current = null;
    }
  }
  return { turns, phase, error, start, stop: () => abort.current?.abort() };
}

/** 归纳按「### 小节」排版 */
export function Synthesis({ text }: { text: string }) {
  return <div className="discuss-synthesis">{text.split('\n').filter(l => l.trim()).map((l, i) =>
    /^#{1,4}\s/.test(l) ? <h4 key={i}>{l.replace(/^#{1,4}\s*/, '')}</h4> : <p key={i}>{l}</p>)}</div>;
}

function Turns({ turns, roster }: { turns: Turn[]; roster: RosterExpert[] }) {
  return <>{[1, 2, 3].map(round => {
    const ts = turns.filter(t => t.round === round);
    if (!ts.length) return null;
    return <div key={round} className="discuss-round"><h4 className="discuss-round-title">{ROUND_LABEL[round]}</h4>
      {ts.map((t, i) => {
        const p = roster.find(r => r.name === t.name);
        return <article key={i} className="discuss-turn" aria-busy={t.pending}>
          <header><Seal name={t.name} initials={p?.initials} domain={p?.domain} size="xs" /><b>{t.name}</b>
            {t.simulated && <small>模拟，非本人发言</small>}{t.pending && <small>正在回答…</small>}</header>
          {round === 3 && !t.pending && !t.error ? <Synthesis text={t.text} /> : <p>{t.text}</p>}
          {t.error && <p className="desk-muted" role="status">{t.error}</p>}
        </article>;
      })}
    </div>;
  })}</>;
}

export function DiscussDrawer({ target, roster, onClose, onDone }: {
  target: DiscussTarget; roster: RosterExpert[]; onClose: () => void; onDone: () => void;
}) {
  const meeting = target.source?.kind === 'meeting';
  const [topic, setTopic] = useState(target.topic);
  const [background, setBackground] = useState('');
  const [picked, setPicked] = useState<string[]>(() => [
    ...(target.lead && roster.some(r => r.id === target.lead) ? [target.lead] : []),
    ...(meeting ? ['meeting'] : []),
  ]);
  const [rounds, setRounds] = useState<1 | 2 | 3>(3);
  const s = useDiscussStream();
  const running = s.phase === 'running';
  useEffect(() => { if (s.phase === 'done' || s.phase === 'stopped') onDone(); }, [s.phase]); // eslint-disable-line react-hooks/exhaustive-deps

  const choices = [...(meeting ? [{ id: 'meeting', name: '本会', note: '按会议原文回答' }] : []),
    ...roster.map(r => ({ id: r.id, name: r.name, note: r.domain }))];
  const toggle = (id: string) => setPicked(p => p.includes(id) ? p.filter(x => x !== id) : p.length >= 4 ? p : [...p, id]);
  const lead = target.lead && roster.some(r => r.id === target.lead) ? target.lead : picked.find(id => id !== 'meeting') ?? null;
  const source = target.source ?? (topic.trim() && background.trim()
    ? { kind: 'note' as const, origin: '自拟', title: topic.trim(), text: background.trim() } : null);
  const ready = !running && topic.trim() && source && picked.length > 0;
  const go = () => void s.start({
    topic: topic.trim(), source, lead, rounds,
    respondents: picked.map(id => id === 'meeting' ? { kind: 'meeting' } : { kind: 'expert', expertId: id }),
  });

  return <div className="discuss-layer" role="dialog" aria-modal="true" aria-label="研讨">
    <button type="button" className="discuss-scrim" aria-label="关闭研讨" onClick={running ? undefined : onClose} />
    <aside className="discuss-drawer">
      <header className="discuss-head">
        <div><small>研讨 · {target.label || '自拟议题'}</small><h2>{topic || '写下要想透的问题'}</h2></div>
        <button type="button" aria-label="关闭" disabled={running} onClick={onClose}><X size={18} /></button>
      </header>
      {s.phase === 'idle' || s.phase === 'failed' ? <div className="discuss-form">
        <label>研讨的问题<textarea rows={2} value={topic} maxLength={300} onChange={e => setTopic(e.target.value)} /></label>
        {!target.source && <label>背景材料<textarea rows={5} value={background} maxLength={6000}
          placeholder="把相关的事实、数字和已有判断贴在这里，回答者只依据这些材料和常识。" onChange={e => setBackground(e.target.value)} /></label>}
        <fieldset><legend>请谁参与（最多 4 位）</legend><div className="discuss-picks">
          {choices.map(c => <button key={c.id} type="button" aria-pressed={picked.includes(c.id)} onClick={() => toggle(c.id)}>
            {c.name}{c.id === lead && <i>主理</i>}<small>{c.note}</small></button>)}
        </div></fieldset>
        <fieldset><legend>研讨到哪一步</legend><div className="discuss-picks">
          {ROUND_CHOICES.map(([n, label]) => <button key={n} type="button" aria-pressed={rounds === n} onClick={() => setRounds(n)}>{label}</button>)}
        </div></fieldset>
        {s.error && <p className="desk-muted" role="status">{s.error}</p>}
        <div className="discuss-acts"><button type="button" className="primary" disabled={!ready} onClick={go}>开始研讨</button>
          {meeting && target.source?.kind === 'meeting' && <Link to={'/meeting/' + target.source.meetingId}>去会议里问参会人</Link>}</div>
      </div> : <div className="discuss-live">
        <Turns turns={s.turns} roster={roster} />
        {s.error && <p className="desk-muted" role="status">{s.error}</p>}
        {running ? <div className="discuss-acts"><button type="button" onClick={s.stop}>停止</button></div>
          : <p className="desk-muted" role="status">{END_LABEL[s.phase]}</p>}
      </div>}
    </aside>
  </div>;
}

type Detail = { turns: Array<{ round: number; respondent_name: string; simulated: boolean; answer: string }> };

export function DiscussionRecord({ item, roster }: { item: DeskDiscussion; roster: RosterExpert[] }) {
  const [turns, setTurns] = useState<Turn[] | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  const lead = roster.find(r => r.id === item.lead);
  async function load() {
    if (turns) { setTurns(null); return; }
    setState('loading');
    try {
      const d = await client.get<never, Detail>('/meeting-notes/discuss/' + encodeURIComponent(item.id));
      setTurns(d.turns.map(t => ({ round: t.round, name: t.respondent_name, simulated: t.simulated, text: t.answer, pending: false })));
      setState('idle');
    } catch { setState('error'); }
  }
  const meta = [item.date?.slice(5).replace('-', '·'), item.origin, item.meeting, item.names.join('、'),
    item.state === 'stopped' ? '中途停止' : ''].filter(Boolean).join(' · ');
  return <article className="desk-card discuss-record">
    <div className="desk-meta">{meta}</div>
    <h3>{item.topic}</h3>
    {item.synthesis ? <><div className="discuss-by">{lead ? lead.name + ' 主理归纳' : '研讨归纳'}</div><Synthesis text={item.synthesis} /></>
      : <p className="desk-muted">没有归纳，展开看各位的回答。</p>}
    <div className="desk-acts">
      <button type="button" className="expert-more" aria-expanded={!!turns} onClick={load}>{turns ? '收起各轮回答' : '看各轮回答'}</button>
      {item.meetingId && <Link to={'/meeting/' + item.meetingId}>回到会议</Link>}
    </div>
    {state === 'loading' && <p className="desk-muted" role="status">正在读取…</p>}
    {state === 'error' && <p className="desk-muted" role="status">暂时无法读取。</p>}
    {turns && <div className="discuss-live"><Turns turns={turns} roster={roster} /></div>}
  </article>;
}
