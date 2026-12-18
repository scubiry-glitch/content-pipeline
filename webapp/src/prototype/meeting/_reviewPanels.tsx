// 「核」视图的参会人确认与原文面板（P6.17）
import { useEffect, useMemo, useRef, useState } from 'react';
import { meetingNotesApi, type ParticipantReview, type ParticipantReviewCandidate, type SpeakerClue } from '../../api/meetingNotes';
import { BatchSpeakerAdvice } from './BatchSpeakerAdvice';
import { SpeakerAdvice } from './SpeakerAdvice';
import { ParticipantMergeModal } from './ParticipantMergeModal';
import { MonoMeta } from './_atoms';
import { AskButton, type AskRespondentRef } from '../../apps/meeting/ask/askContext';

type ReviewEntry = {
  companions?: ParticipantReview['companions'];
  clues?: SpeakerClue[];
  participantId: string; canLearnAlias?: boolean; sourceVersion?: string; sourceObservation?: boolean;
  reviewed: boolean; rejected: boolean; canonicalName: string | null; candidates: ParticipantReviewCandidate[];
};

type MergeTarget = {
  id: string; name: string; participantId?: string; canLearnAlias?: boolean;
  sourceVersion?: string; candidates?: ParticipantReviewCandidate[]; clues?: SpeakerClue[]; preferredName?: string;
};

export function useParticipantReview(meetingId: string | undefined) {
  const [entries, setEntries] = useState<Record<string, ReviewEntry>>({});
  const [loaded, setLoaded] = useState(false);
  const [revision, setRevision] = useState(0);
  const lastMeeting = useRef<string>();
  useEffect(() => {
    if (!meetingId) return;
    let cancelled = false;
    if (lastMeeting.current !== meetingId) { setLoaded(false); setEntries({}); }
    lastMeeting.current = meetingId;
    meetingNotesApi.getParticipantsReview(meetingId)
      .then((r) => {
        if (cancelled) return;
        const m: Record<string, ReviewEntry> = {};
        (r.items ?? []).forEach((it) => {
          m[it.rawLabel] = {
            participantId: it.participantId, clues: it.clues, companions: it.companions,
            canLearnAlias: it.canLearnAlias, sourceVersion: it.sourceVersion,
            reviewed: it.status === 'confirmed', rejected: it.status === 'rejected',
            sourceObservation: it.sourceObservation,
            canonicalName: it.confirmedPerson?.canonicalName ?? null,
            candidates: it.candidates ?? [],
          };
        });
        setEntries(m);
        setLoaded(true);
      })
      .catch(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
  }, [meetingId, revision]);
  return { entries, loaded, refresh: () => setRevision(n => n + 1) };
}

/** 未确认人数：名单里未审核 + 原稿里出现但不在名单里的标签 */
type RosterParticipant = { id?: string; name: string; rawLabel?: string; role?: string };
// 复核记录按原稿标签（说话人N）登记；名单里 name 可能已是推断出的称呼
const reviewKey = (p: RosterParticipant) => p.rawLabel ?? p.name;
const listedLabels = (participants: RosterParticipant[]) =>
  new Set(participants.flatMap((p) => [p.name, p.rawLabel].filter((x): x is string => Boolean(x))));

export function countUnconfirmed(
  participants: RosterParticipant[],
  entries: Record<string, ReviewEntry>,
): number {
  const listed = listedLabels(participants);
  const pendingListed = participants.filter((p) => {
    const e = entries[reviewKey(p)];
    return e && !e.reviewed && !e.rejected;
  }).length;
  const extras = Object.entries(entries).filter(([label, e]) => e.sourceObservation && !e.rejected && !e.reviewed
    && !listed.has(label) && !(e.canonicalName && listed.has(e.canonicalName))).length;
  return pendingListed + extras;
}

export function ParticipantReviewPanel({ meetingId, participants, entries, loaded, readOnly, onChanged }: {
  meetingId: string | undefined;
  participants: RosterParticipant[];
  entries: Record<string, ReviewEntry>;
  loaded: boolean;
  readOnly?: boolean;
  onChanged?: () => void;
}) {
  const [mergeFor, setMergeFor] = useState<MergeTarget | null>(null);
  const listed = listedLabels(participants);
  const extras = Object.entries(entries).filter(([label, e]) => e.sourceObservation && !e.rejected
    && !listed.has(label) && !(e.canonicalName && listed.has(e.canonicalName)));

  if (!loaded) return <Note>正在读取参会人复核状态…</Note>;
  if (participants.length === 0 && extras.length === 0) return <Note>本场尚无可确认的参会人。</Note>;

  const row = (key: string, name: string, role: string | undefined, entry: ReviewEntry | undefined, fallbackId?: string) => (
    <div key={key} style={{
      display: 'flex', alignItems: 'center', gap: 12, padding: '12px 0', borderTop: '1px solid var(--line-2)',
    }}>
      <div style={{
        width: 32, height: 32, borderRadius: 6, background: 'var(--paper-3)', flexShrink: 0,
        color: 'var(--ink-2)', fontFamily: 'var(--mono)', fontSize: 11, fontWeight: 600,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}>{name.slice(0, 2)}</div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13.5, fontWeight: 500 }}>{name}</div>
        {role && <div style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 2 }}>{role}</div>}
        {entry && (entry.reviewed
          ? <div style={{ fontSize: 11.5, color: '#059669', marginTop: 3 }}>✓ 已确认{entry.canonicalName && entry.canonicalName !== name ? ` · ${entry.canonicalName}` : ''}</div>
          : entry.sourceObservation && !listed.has(name)
            ? <div style={{ fontSize: 11.5, color: '#b45309', marginTop: 3 }}>原稿标签，未进名单</div>
            : <div style={{ fontSize: 11.5, color: '#b45309', marginTop: 3 }}>未确认</div>)}
        {!readOnly && entry?.companions?.map(hint => (
          <details key={hint.name} style={{ fontSize: 12, marginTop: 6, lineHeight: 1.65, color: 'var(--ink-2)' }}>
            <summary style={{ cursor: 'pointer' }}>共同出席待核 · <strong>{hint.name}</strong> · {hint.time ?? `第 ${hint.line} 行`}</summary>
            <div>“{hint.text}”</div>
            <div>仅提示可能在场，发言归属需另行核实。</div>
          </details>
        ))}
        {!readOnly && meetingId && entry?.participantId && !entry.reviewed && !entry.rejected && (
          <SpeakerAdvice key={meetingId + entry.participantId + entry.sourceVersion}
            meetingId={meetingId} participantId={entry.participantId} sourceVersion={entry.sourceVersion}
            clues={entry.clues} candidates={entry.candidates} onReview={candidate => setMergeFor({
              id: fallbackId ?? entry.participantId, name, participantId: entry.participantId,
              candidates: [candidate], preferredName: candidate.person.canonicalName, clues: entry.clues, canLearnAlias: entry.canLearnAlias, sourceVersion: entry.sourceVersion,
            })} />
        )}
      </div>
      <AskButton label="问他" title={`以「${name}」的身份模拟回答`} style={{ padding: '4px 9px', fontSize: 12 }}
        focus={{ kind: '人物', title: `${name} 在本场的立场与关切` }}
        respondents={[{ kind: 'participant', id: fallbackId ?? name, name }]} />
      {!readOnly && entry?.participantId && meetingId && (
        <button
          type="button"
          onClick={() => setMergeFor({
            id: fallbackId ?? entry.participantId, name, participantId: entry.participantId,
            candidates: entry.candidates, clues: entry.clues, canLearnAlias: entry.canLearnAlias, sourceVersion: entry.sourceVersion,
          })}
          style={{
            flexShrink: 0, padding: '5px 10px', borderRadius: 6, cursor: 'pointer', fontSize: 12,
            border: `1px solid ${entry.reviewed ? 'var(--line)' : 'var(--ink)'}`,
            background: entry.reviewed ? 'transparent' : 'var(--ink)',
            color: entry.reviewed ? 'var(--ink-2)' : 'var(--paper)',
          }}
        >{entry.reviewed ? '改' : '确认'}</button>
      )}
    </div>
  );

  // 未确认的排前面
  const sorted = [...participants].sort((x, y) => Number(Boolean(entries[reviewKey(x)]?.reviewed)) - Number(Boolean(entries[reviewKey(y)]?.reviewed)));
  const visible = [...sorted.map(p => entries[reviewKey(p)]), ...extras.map(([, e]) => e)];
  const targets = !meetingId || readOnly ? [] : visible.flatMap(e =>
    e?.participantId && e.sourceVersion && !e.reviewed && !e.rejected
      ? [{ participantId: e.participantId, sourceVersion: e.sourceVersion }] : []);
  return (
    <div style={{ maxWidth: 720 }}>
      <BatchSpeakerAdvice key={meetingId} meetingId={meetingId ?? ''} targets={targets}>
      {sorted.map((p, i) => row(`p-${i}`, p.name, p.role, entries[reviewKey(p)], p.id))}
      {extras.map(([label, e]) => row(`x-${e.participantId}`, label, undefined, e))}
      {mergeFor && meetingId && (
        <ParticipantMergeModal
          meetingId={meetingId}
          participant={mergeFor}
          onClose={() => setMergeFor(null)}
          onMerged={() => { setMergeFor(null); if (onChanged) onChanged(); else window.location.reload(); }}
        />
      )}
      </BatchSpeakerAdvice>
    </div>
  );
}

type Turn = { index?: number; turn?: number; speaker?: string; text?: string; content?: string };

/** 原文里选中的段落：起止段号 + 选中文字 */
type TurnSelection = { from: number; to: number; text: string };

function turnOf(node: Node | null): number | null {
  const el = node instanceof Element ? node : node?.parentElement ?? null;
  const row = el?.closest('[data-turn]');
  const n = row ? Number(row.getAttribute('data-turn')) : NaN;
  return Number.isFinite(n) ? n : null;
}

export function TranscriptPanel({ turns, focusTurn }: { turns: Turn[]; focusTurn: number | null }) {
  const [q, setQ] = useState('');
  const focusRef = useRef<HTMLDivElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [sel, setSel] = useState<TurnSelection | null>(null);
  // 选中一段原文 → 底部浮出「就这段问」（手机长按选择同样触发 selectionchange）
  useEffect(() => {
    const onSel = () => {
      const s = window.getSelection();
      const box = boxRef.current;
      if (!s || s.isCollapsed || !box || !s.anchorNode || !box.contains(s.anchorNode)) return;
      const a = turnOf(s.anchorNode); const b = turnOf(s.focusNode);
      const text = s.toString().trim();
      if (a == null || b == null || !text) return;
      setSel({ from: Math.min(a, b), to: Math.max(a, b), text: text.slice(0, 2000) });
    };
    document.addEventListener('selectionchange', onSel);
    return () => document.removeEventListener('selectionchange', onSel);
  }, []);
  const rows = useMemo(() => turns.map((t, i) => ({
    n: typeof t.turn === 'number' ? t.turn : typeof t.index === 'number' ? t.index : i + 1,
    speaker: t.speaker ?? '',
    text: t.text ?? t.content ?? '',
  })), [turns]);
  const shown = q.trim() ? rows.filter((r) => r.text.includes(q.trim()) || r.speaker.includes(q.trim())) : rows;
  useEffect(() => {
    if (focusTurn != null) focusRef.current?.scrollIntoView({ block: 'center' });
  }, [focusTurn, rows.length]);

  if (rows.length === 0) return <Note>本场没有可展示的逐字原文。</Note>;
  const selTurns = sel ? rows.filter((r) => r.n >= sel.from && r.n <= sel.to) : [];
  const selSpeakers = Array.from(new Set(selTurns.map((r) => r.speaker).filter(Boolean))).slice(0, 2);
  return (
    <div ref={boxRef} style={{ maxWidth: 760 }}>
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="在原文里搜索；选中一段文字可以就这段提问"
        style={{
          width: '100%', boxSizing: 'border-box', padding: '8px 10px', marginBottom: 8,
          border: '1px solid var(--line)', borderRadius: 6, background: 'var(--paper)',
          color: 'var(--ink)', fontSize: 13,
        }}
      />
      {shown.map((r) => {
        const focused = r.n === focusTurn;
        return (
          <div
            key={r.n}
            id={`turn-${r.n}`}
            data-turn={r.n}
            ref={focused ? focusRef : undefined}
            style={{
              padding: '10px 10px', borderTop: '1px solid var(--line-2)',
              background: focused ? 'var(--accent-soft)' : 'transparent',
              borderRadius: focused ? 4 : 0,
            }}
          >
            <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', marginBottom: 3 }}>
              <MonoMeta>#T{r.n}</MonoMeta>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-2)' }}>{r.speaker}</span>
            </div>
            <div style={{ fontSize: 14, lineHeight: 1.65, color: 'var(--ink)', fontFamily: 'var(--serif)' }}>{r.text}</div>
          </div>
        );
      })}
      {shown.length === 0 && <Note>没有匹配的发言。</Note>}
      {sel && selTurns.length > 0 && (
        <div style={{
          // fixed：这页是整页滚动，sticky 以 main 为参照不会贴到视口底部
          position: 'fixed', zIndex: 250, bottom: 16, left: '50%', transform: 'translateX(-50%)',
          width: 'min(520px, calc(100vw - 24px))', display: 'flex', alignItems: 'center', gap: 8,
          padding: '8px 10px', borderRadius: 8, background: 'var(--ink)', color: 'var(--paper)',
          boxShadow: '0 8px 20px -10px rgba(0,0,0,0.4)', fontSize: 12.5,
        }}>
          <span style={{ flex: 1, minWidth: 0 }}>已选 #T{sel.from}{sel.to !== sel.from ? `–#T${sel.to}` : ''}</span>
          <AskButton label="就这段问" style={{ padding: '3px 10px', fontSize: 12.5 }}
            focus={{
              kind: '原文', title: `#T${sel.from}${sel.to !== sel.from ? `–#T${sel.to}` : ''}：${sel.text.slice(0, 40)}${sel.text.length > 40 ? '…' : ''}`,
              text: sel.text, turns: selTurns.map((r) => r.n).slice(0, 40),
            }}
            respondents={[{ kind: 'meeting', name: '本会' } as AskRespondentRef,
              ...selSpeakers.map((sp) => ({ kind: 'participant', id: sp }) as AskRespondentRef)]} />
          <button type="button" onClick={() => { setSel(null); window.getSelection()?.removeAllRanges(); }} aria-label="取消选择"
            style={{ border: 0, background: 'transparent', color: 'var(--paper)', cursor: 'pointer', fontSize: 13 }}>✕</button>
        </div>
      )}
    </div>
  );
}

function Note({ children }: { children: string }) {
  return <div style={{ color: 'var(--ink-3)', fontSize: 13, padding: '20px 0' }}>{children}</div>;
}
