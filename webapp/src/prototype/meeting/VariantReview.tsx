// VariantReview — C 视图 · 核（P6.17）
// 复核与跟进：待复核（议题里的待确认关系 / 无主承诺）、归属审核、参会人确认、逐字原文、质量与运行详情。
import { useEffect, useState } from 'react';
import { meetingNotesApi } from '../../api/meetingNotes';
import { useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import { TopicBriefsView } from '../../apps/meeting/topics/TopicBriefsView';
import { MobileSubTabs, SectionLabel } from './_atoms';
import { useForceMock } from './_mockToggle';
import { useMeetingDetail, type MeetingShellContext } from './MeetingDetailShell';
import { ScopeInbox } from './ScopeInbox';
import { StagedRunDetails } from './GenerationCenter';
import { SecQualityAudit, CostAndTensionCard } from './_qualityPanels';
import { ParticipantReviewPanel, TranscriptPanel, countUnconfirmed, useParticipantReview } from './_reviewPanels';
import { useIsMobile } from '../../shared/useIsMobile';

type ReviewTab = 'pending' | 'scope' | 'people' | 'transcript' | 'quality';
const TABS: ReviewTab[] = ['pending', 'scope', 'people', 'transcript', 'quality'];
const isReviewTab = (v: string | null): v is ReviewTab => TABS.includes(v as ReviewTab);

export function VariantReview() {
  const { id } = useParams<{ id: string }>();
  const isMobile = useIsMobile();
  const forceMock = useForceMock();
  const ctx = useOutletContext<MeetingShellContext | undefined>();
  const { detail, state } = useMeetingDetail();
  const [searchParams, setSearchParams] = useSearchParams();
  const turnParam = searchParams.get('turn');
  const focusTurn = turnParam != null && /^\d+$/.test(turnParam) ? Number(turnParam) : null;
  const canReviewScope = !forceMock && !detail?.shared && !!id && !!ctx?.onScopeChange;
  const requestedTab = searchParams.get('tab');
  const qTab = requestedTab === 'scope' && !canReviewScope ? null : requestedTab;
  const tab: ReviewTab = isReviewTab(qTab) ? qTab : focusTurn != null ? 'transcript' : 'pending';
  const setTab = (next: ReviewTab) => {
    setSearchParams((prev) => {
      const p = new URLSearchParams(prev);
      if (next === 'pending') p.delete('tab'); else p.set('tab', next);
      if (next !== 'transcript') p.delete('turn');
      return p;
    }, { replace: true });
  };

  const readOnly = detail?.shared === true;
  const meetingId: string | undefined = id ?? detail?.analysis?.meetingId;
  const participants: Array<{ id?: string; name: string; rawLabel?: string; role?: string }> =
    Array.isArray(detail?.analysis?.participants) ? detail.analysis.participants : [];
  // 逐字原文：成员页按需拉 /transcript（分享页不提供原文）
  const [transcript, setTranscript] = useState<{ id: string; turns: Array<{ turn: number; speaker: string | null; text: string }> } | null>(null);
  const [transcriptError, setTranscriptError] = useState(false);
  const needTranscript = !readOnly && !forceMock && Boolean(meetingId) && (tab === 'transcript' || tab === 'pending');
  useEffect(() => {
    if (!needTranscript || !meetingId || transcript?.id === meetingId) return;
    let active = true;
    setTranscriptError(false);
    meetingNotesApi.getMeetingTranscript(meetingId)
      .then((r) => { if (active) setTranscript({ id: meetingId, turns: r.turns ?? [] }); })
      .catch(() => { if (active) setTranscriptError(true); });
    return () => { active = false; };
  }, [needTranscript, meetingId, transcript?.id]);
  const turns = transcript?.id === meetingId ? transcript.turns : (detail?.transcript ?? detail?.turns ?? []);
  const review = useParticipantReview(readOnly ? undefined : meetingId);
  const unconfirmed = countUnconfirmed(participants, review.entries);
  const [pendingCount, setPendingCount] = useState<number | null>(null);

  if (!forceMock && state === 'loading') return <Center>加载中…</Center>;
  if (!forceMock && (state === 'error' || state === 'skipped')) {
    return <Center>{state === 'error' ? 'API 请求失败 · 请检查后端服务' : '该会议不存在或 id 不是 UUID'}</Center>;
  }

  const items: ReadonlyArray<{ id: ReviewTab; label: string }> = [
    { id: 'pending', label: pendingCount ? `待复核 ${pendingCount}` : '待复核' },
    ...(canReviewScope ? [{ id: 'scope' as const, label: '归属审核' }] : []),
    { id: 'people', label: unconfirmed ? `参会人 ${unconfirmed}` : '参会人' },
    { id: 'transcript', label: '原文' },
    { id: 'quality', label: '质量' },
  ];

  return (
    <div style={{
      width: '100%', height: '100%', background: 'var(--paper)', color: 'var(--ink)',
      display: 'flex', flexDirection: 'column', fontFamily: 'var(--sans)', overflow: 'hidden',
    }}>
      <MobileSubTabs items={items} value={tab} onChange={setTab} />
      <div style={{ flex: 1, overflowY: 'auto', padding: isMobile ? '14px 16px 40px' : '28px 56px 60px' }}>
        {tab === 'pending' && (
          <TopicBriefsView
            targetKind="meeting"
            targetId={meetingId}
            readOnly={readOnly}
            sharedData={detail?.presentation?.topics}
            sharedError={detail?.presentation?.topicError}
            transcriptTurns={turns}
            initialFilter="review"
            onPendingCount={setPendingCount}
          />
        )}
        {tab === 'scope' && id && <ScopeInbox id={id} onChange={ctx?.onScopeChange} />}
        {tab === 'people' && (
          <ParticipantReviewPanel
            meetingId={meetingId}
            participants={participants}
            entries={review.entries}
            loaded={readOnly || review.loaded}
            onChanged={() => { review.refresh(); ctx?.onParticipantsChange?.(); }}
            readOnly={readOnly}
          />
        )}
        {tab === 'transcript' && (transcriptError
          ? <div style={{ color: 'var(--ink-3)', fontSize: 13, padding: '20px 0' }}>原文加载失败，请稍后重试。</div>
          : !readOnly && transcript?.id !== meetingId && !forceMock
            ? <div style={{ color: 'var(--ink-3)', fontSize: 13, padding: '20px 0' }}>正在读取原文…</div>
            : <TranscriptPanel turns={Array.isArray(turns) ? turns : []} focusTurn={focusTurn} />)}
        {tab === 'quality' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
            <SecQualityAudit />
            <CostAndTensionCard />
            {ctx?.runMode === 'staged' && ctx.runId && (
              <div style={{ maxWidth: 860 }}>
                <SectionLabel>分析运行 · Staged</SectionLabel>
                <StagedRunDetails key={ctx.runId} runId={ctx.runId} />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Center({ children }: { children: string }) {
  return (
    <div style={{
      width: '100%', height: '100%', background: 'var(--paper)', color: 'var(--ink-3)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, padding: 24,
    }}>{children}</div>
  );
}

export default VariantReview;
