import { LedgerHistory } from './LedgerHistory';
import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { meetingNotesApi as api } from '../api/meetingNotes';
import type { FollowData, LedgerItem } from '../api/scopeFollow';
import { meetingTranscriptTurnLink } from './appLinks';
import { useRead } from '../apps/knowledge/useKnowledgeRead';

const states: Record<string, string> = {
  on_track: '进行中',
  slipped: '逾期',
  at_risk: '有风险',
  cancelled: '已取消',
  done: '已完成',
  current: '当前决策',
};
export function LedgerTrace({
  meetingId,
  item,
  references,
  scopeId,
}: {
  meetingId: string;
  item: LedgerItem;
  references: FollowData['references'];
  scopeId?: string | null;
}) {
  const ledger = item.kind + ':' + item.id;
  const links = references?.filter((r) => r.ledger === ledger);
  return (
    <span style={{ display: 'grid', gap: 4 }}>
      <strong>{item.text}</strong>
      <small>
        {[
          item.owner ?? (item.kind === 'commitment' ? '责任人未定' : null),
          item.dueAt?.slice(0, 10),
          states[item.state] ?? item.state,
        ]
          .filter(Boolean)
          .join(' · ')}
      </small>
      <Link to={meetingTranscriptTurnLink(meetingId, item.anchors?.[0])}>来源会议原文</Link>
      <LedgerHistory kind={item.kind} id={item.id} scopeId={scopeId}/>
      {!links
        ? '故事线暂不可用'
        : links.length
          ? links.map((r) => (
              <Link
                key={r.lineId}
                to={
                  '/kb/storylines?' +
                  new URLSearchParams({
                    view: 'execution',
                    line: r.lineId,
                    version: r.version,
                    ledger,
                    ...(scopeId ? { scopeId } : {}),
                  })
                }
              >
                {r.label} · 版本 {r.version.slice(0, 8)}
              </Link>
            ))
          : '尚未归线'}
    </span>
  );
}
type Props = { meetingId: string; id: string; scopeId?: string | null };
function TraceRead({ meetingId, id, scopeId }: Props) {
  const read = useRead(
    useCallback(
      (signal: AbortSignal) => api.scopeFollowUp(meetingId, signal, scopeId, id),
      [meetingId, scopeId, id],
    ),
  );
  const data = read?.data?.data;
  const item = data?.items.find((i) => i.kind === 'commitment' && i.id === id);
  return !read ? (
    '读取中…'
  ) : item && data ? (
    <LedgerTrace {...{ meetingId, item, scopeId }} references={data.references} />
  ) : (
    <span role="status">承诺依据暂不可用，请重新核对。</span>
  );
}
export function CommitmentTrace(props: Props) {
  const [open, set] = useState(false);
  return (
    <span>
      <button type="button" aria-expanded={open} onClick={() => set(!open)}>
        {open ? '收起依据' : '查看承诺依据'}
      </button>
      {open && <TraceRead {...props} />}
    </span>
  );
}
