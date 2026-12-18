import { Link } from 'react-router-dom';
import { meetingTranscriptTurnLink } from '../../shared/appLinks';

type Source = { meetingId: string; anchors?: number[]; excerpt?: string | null };

export function ScopeEvidence({ id, sources }: { id: string; sources: Source[] }) {
  const meetings = new Set<string>();
  const citations = new Map<string, Source>();
  for (const source of sources) {
    const turn = source.anchors?.[0];
    if (turn == null && !source.excerpt?.trim()) {
      meetings.add(source.meetingId);
    } else {
      citations.set(JSON.stringify([source.meetingId, turn, source.excerpt]), source);
    }
  }
  const current = meetings.delete(id);
  return (
    <>
      {[...citations].map(([key, source]) => (
        <Link key={key} to={meetingTranscriptTurnLink(source.meetingId, source.anchors?.[0])}>
          {source.excerpt?.trim() || (source.meetingId === id ? '本场原文' : '关联会议原文')}
          {source.anchors?.length ? '' : '（查看全文）'}
        </Link>
      ))}
      {current && <Link to={meetingTranscriptTurnLink(id)}>本场原文</Link>}
      {meetings.size > 0 && (
        <details className="sr-sources">
          <summary>{`关联会议 · ${meetings.size} 场`}</summary>
          <div>
            {[...meetings].map((meetingId, i) => (
              <Link key={meetingId} to={meetingTranscriptTurnLink(meetingId)}>
                会议 {i + 1} 原文
              </Link>
            ))}
          </div>
        </details>
      )}
    </>
  );
}
