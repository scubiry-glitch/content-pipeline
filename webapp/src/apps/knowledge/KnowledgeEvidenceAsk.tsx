import { createContext, lazy, Suspense, useCallback, useContext, useState, type MouseEvent, type ReactNode } from 'react';
import type { AskFocus, AskRespondentRef, OpenAskOptions } from '../meeting/ask/askContext';
import './knowledge-ask.css';

const LazyEvidenceAskHost = lazy(() => import('./KnowledgeEvidenceAskHost'));

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface EvidenceAskRequest {
  meetingId: string;
  meetingTitle: string;
  focus: AskFocus;
  respondents?: AskRespondentRef[];
}

type OpenEvidenceAsk = (req: EvidenceAskRequest) => void;

const KnowledgeEvidenceAskContext = createContext<OpenEvidenceAsk | null>(null);

export function KnowledgeEvidenceAskProvider({ children }: { children: ReactNode }) {
  const existing = useContext(KnowledgeEvidenceAskContext);
  const [active, setActive] = useState<{
    meetingId: string;
    meetingTitle: string;
    seq: number;
    options: OpenAskOptions;
  } | null>(null);

  const openEvidenceAsk = useCallback<OpenEvidenceAsk>((req) => {
    if (!UUID_RE.test(req.meetingId)) return;
    setActive((prev) => ({
      meetingId: req.meetingId,
      meetingTitle: req.meetingTitle || '来源会议',
      seq: (prev?.seq ?? 0) + 1,
      options: { focus: req.focus, respondents: req.respondents },
    }));
  }, []);

  if (existing) return <>{children}</>;

  return (
    <KnowledgeEvidenceAskContext.Provider value={openEvidenceAsk}>
      {children}
      {active && (
        <Suspense fallback={null}>
          <LazyEvidenceAskHost
            meetingId={active.meetingId}
            meetingTitle={active.meetingTitle}
            seq={active.seq}
            options={active.options}
          />
        </Suspense>
      )}
    </KnowledgeEvidenceAskContext.Provider>
  );
}

export function EvidenceAskButton({
  meetingId,
  meetingTitle = '来源会议',
  focus,
  respondents,
  label = '问',
  title,
  className,
}: {
  meetingId?: string | null;
  meetingTitle?: string;
  focus: AskFocus;
  respondents?: AskRespondentRef[];
  label?: string;
  title?: string;
  className?: string;
}) {
  const openEvidenceAsk = useContext(KnowledgeEvidenceAskContext);
  if (!openEvidenceAsk || !meetingId || !UUID_RE.test(meetingId)) return null;
  const onClick = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    openEvidenceAsk({ meetingId, meetingTitle, focus, respondents });
  };
  return (
    <button
      type="button"
      className={className ? `kb-evidence-ask-btn ${className}` : 'kb-evidence-ask-btn'}
      onClick={onClick}
      onKeyDown={(e) => e.stopPropagation()}
      title={title ?? `就「${focus.title.slice(0, 30)}」追问来源会议`}
    >
      {label}
    </button>
  );
}
