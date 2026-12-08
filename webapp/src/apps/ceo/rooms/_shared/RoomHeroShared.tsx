import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { formatMeetingChip, isTestMeeting } from './meetingTitle';
import { ceoPlanningApi } from '../../planning/planningApi';
import { findRoomBySlug, type PrismRoom } from '../../shared/PrismRegistry';
import { agendaState, fetchRoomsPulse, type RoomPulseItem, type RoomsPulse } from '../../shared/roomPulse';
import './roomHero.css';

export function AgendaButton({ item, state, onSaved }: {
  item: RoomPulseItem;
  state: ReturnType<typeof agendaState>;
  onSaved?: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState(false);
  if (!item.rowId || !item.headline) return null;
  const added = saved || state === 'saved';
  async function save() {
    setSaving(true);
    setError(false);
    try {
      await ceoPlanningApi.saveItem(`manual:${item.rowId}`, {
        state: 'planned',
        title: `【${findRoomBySlug(item.room)?.label}·${item.featureName}】${item.headline}`.slice(0, 280),
        nextStep: item.topQuestion?.slice(0, 480) || undefined,
      });
      setSaved(true);
      onSaved?.();
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }
  return <span className="ceo-agenda-action">
    <button type="button" disabled={saving || added || state === 'done'} onClick={save}>
      {state === 'done' ? '✓ 已收口' : added ? '✓ 已在本周议程' : saving ? '正在保存…' : '＋ 纳入本周议程'}
    </button>
    {error && <small role="alert">保存失败，请重试</small>}
  </span>;
}

export function RoomAgendaAction({ slug, generatedAt }: { slug: PrismRoom['slug']; generatedAt: string }) {
  const [pulse, setPulse] = useState<RoomsPulse | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    fetchRoomsPulse(controller.signal).then(next => {
      if (!controller.signal.aborted) setPulse(next);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [slug, generatedAt, attempt]);
  const item = pulse?.rooms[slug];
  if (error) return <button type="button" onClick={() => setAttempt(n => n + 1)}>重试读取议程</button>;
  if (!item || !pulse) return null;
  if (item.generatedAt !== generatedAt) return <small>已有更新，刷新页面可查看最新分析。</small>;
  return <AgendaButton key={item.rowId} item={item} state={agendaState(pulse, item.rowId)} />;
}

export function HeroQuestions({ questions }: { questions: Array<{ q: string }> }) {
  if (!questions.length) return null;
  return <ol className="ceo-hero-questions">
    {questions.map(({ q }, index) => <li key={index}>{q}</li>)}
  </ol>;
}

export function EvidenceDetails({ label, children }: { label: string; children: ReactNode }) {
  return <details className="ceo-evidence">
    <summary>{label}</summary>
    <div>{children}</div>
  </details>;
}

export function RoomDetails({ label, children }: { label: string; children: ReactNode }) {
  const [visited, setVisited] = useState(false);
  return <details className="ceo-room-details" onToggle={event => { if (event.currentTarget.open) setVisited(true); }}>
    <summary>{label}</summary>
    {visited && <div className="ceo-room-panels">{children}</div>}
  </details>;
}

interface MeetingRef { meetingId: string; title: string; date: string; note?: string; quote?: string }

export function MeetingEvidence({ evidence }: { evidence: MeetingRef[] }) {
  const refs = new Map(evidence.filter(e => e.meetingId && !isTestMeeting(e.title)).map(e => [e.meetingId, e]));
  if (!refs.size) return null;
  return <EvidenceDetails label={`查看依据（${refs.size} 场会）`}>
    {Array.from(refs.values(), e => <Link key={e.meetingId} to={`/meeting/${e.meetingId}/a`}
      title={e.note || e.quote || e.title}>{formatMeetingChip(e.title, e.date)}</Link>)}
  </EvidenceDetails>;
}
