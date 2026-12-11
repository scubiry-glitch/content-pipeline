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
  if (!item.agendaKey || !item.headline) return null;
  const agendaKey = item.agendaKey;
  const added = saved || state === 'saved';
  async function save() {
    setSaving(true);
    setError(false);
    try {
      await ceoPlanningApi.saveItem(agendaKey, {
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
  return <AgendaButton key={item.agendaKey ?? item.rowId} item={item} state={agendaState(pulse, item)} />;
}

/**
 * 图优先布局的结论横条（ADR-006 P6.11）：房间顶部一行——AI 审查的一句结论 + 纳入议程，
 * 下面先放图，详细审查在图下方（detailsId 指向审查块）。结论取自 /rooms/pulse（与首页「今日先看」同源）；
 * 读不到或还没有结论时不占位。
 */
export function RoomHeadlineStrip({ slug, detailsId }: { slug: PrismRoom['slug']; detailsId: string }) {
  const [pulse, setPulse] = useState<RoomsPulse | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetchRoomsPulse(controller.signal).then(next => {
      if (!controller.signal.aborted) setPulse(next);
    }).catch(() => undefined);
    return () => controller.abort();
  }, [slug]);
  const item = pulse?.rooms[slug];
  if (!pulse || !item?.headline) return null;
  return <div className="ceo-headline-strip" role="note" aria-label="本房间结论">
    <p>{item.headline}</p>
    <div className="ceo-headline-strip-actions">
      <AgendaButton key={item.agendaKey ?? item.rowId} item={item} state={agendaState(pulse, item)} />
      <button type="button" className="ceo-headline-strip-jump"
        onClick={() => document.getElementById(detailsId)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
        看审查 ↓
      </button>
    </div>
  </div>;
}

export function HeroQuestions({ questions }: { questions: Array<{ q: string }> }) {
  if (!questions.length) return null;
  return <ol className="ceo-hero-questions">
    {questions.map(({ q }, index) => <li key={index}>{q}</li>)}
  </ol>;
}

export function EvidenceDetails({ label, children }: { label: string; children: ReactNode }) {
  return <details open className="ceo-evidence">
    <summary>{label}</summary>
    <div>{children}</div>
  </details>;
}

export function RoomDetails({ label, children }: { label: string; children: ReactNode }) {
  return <section aria-label={label} className="ceo-room-panels">{children}</section>;
}

interface MeetingRef { meetingId?: string; assetId?: string; title: string; date: string; note?: string; quote?: string }

export function MeetingEvidence({ evidence }: { evidence: MeetingRef[] }) {
  const refs = new Map(evidence.filter(e => e.meetingId && !isTestMeeting(e.title)).map(e => [e.meetingId!, e]));
  if (!refs.size) return null;
  return <EvidenceDetails label={`会议依据（${refs.size} 场会）`}>
    {Array.from(refs.values(), e => <Link key={e.meetingId} to={`/meeting/${e.meetingId}/a`}
      title={e.note || e.quote || e.title}>{formatMeetingChip(e.title, e.date)}</Link>)}
  </EvidenceDetails>;
}

/** 知识库文档依据（ADR-006 P6.10）：证据里带 assetId 的条目，链接到文档详情 */
export function DocumentEvidence({ evidence }: { evidence: MeetingRef[] }) {
  const refs = new Map(evidence.filter(e => e.assetId).map(e => [e.assetId!, e]));
  if (!refs.size) return null;
  return <EvidenceDetails label={`文档依据（${refs.size} 份）`}>
    {Array.from(refs.values(), e => <Link key={e.assetId} to={`/assets/${e.assetId}`}
      title={e.note || e.title}>{formatMeetingChip(e.title, e.date)}</Link>)}
  </EvidenceDetails>;
}
