import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { boardUrl, useBoard, type BoardContext } from './OperationsControls';
import { knowledgeRequest } from './knowledgeApi';
import { Pending } from './useKnowledgeRead';

interface ReviewItem {
  id: string;
  title: string;
  status: 'suggested' | 'insufficient' | 'ambiguous' | 'excluded' | 'clearance';
  lineKey: string | null;
  lineLabel: string | null;
  examples: string[];
  reason: string;
}

const groups: Record<ReviewItem['status'], string> = {
  suggested: '有归属依据',
  clearance: '需核实密级',
  ambiguous: '归属证据有分歧',
  excluded: '有人工移出记录',
  insufficient: '需补项目证据',
};

export function DocumentOwnershipReview({
  ctx,
  basePath,
  revision,
  onApplied,
}: {
  ctx: BoardContext;
  basePath: string;
  revision: number;
  onApplied: () => void;
}) {
  const url = boardUrl('documents/ownership-review', ctx);
  const [reload, setReload] = useState(0);
  const result = useBoard<{ data: { items: ReviewItem[]; fingerprint: string; editable: boolean } }>(
    url,
    revision + reload,
  );
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const review = result?.data?.data;
  async function apply() {
    if (!review || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const { data } = await knowledgeRequest<{ data: { applied: number; remaining: number } }>(
        url,
        'POST',
        undefined,
        { fingerprint: review.fingerprint },
      );
      if (mounted.current) {
        setMessage(`已回读确认 ${data.applied} 份归属，剩余 ${data.remaining} 份待复核。`);
        onApplied();
      }
    } catch (e) {
      if (mounted.current) {
        setMessage(e instanceof Error ? e.message : '归属写入失败');
        setReload((n) => n + 1);
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  const suggested = review?.items.filter((item) => item.lineKey).length ?? 0;
  return (
    <section aria-label="全量归属复核" style={{ marginBottom: 16 }}>
      <h2>全量归属复核</h2>
      <p>覆盖当前范围的全部待归属文档，共 {review?.items.length ?? '…'} 份。</p>
      {message && <p role="status">{message}</p>}
      {!review && <Pending error={result?.error} />}
      {review &&
        Object.entries(groups).map(([status, label]) => {
          const items = review.items.filter((item) => item.status === status);
          return (
            items.length > 0 && (
              <details key={status}>
                <summary>
                  {label}（{items.length}）
                </summary>
                <ul>
                  {items.map((item) => (
                    <li key={item.id}>
                      <Link to={`${basePath}/nodes/${encodeURIComponent(item.id)}?kind=document`}>
                        {item.title}
                      </Link>
                      {item.lineKey && (
                        <>
                          {' '}
                          →{' '}
                          <Link to={`${basePath}/storylines/${encodeURIComponent(item.lineKey)}`}>
                            {item.lineLabel}
                          </Link>
                        </>
                      )}
                      <div>
                        {item.reason}{' '}
                        {item.examples.map((id, i) => (
                          <Link key={id} to={`${basePath}/nodes/${encodeURIComponent(id)}?kind=document`}>
                            先例 {i + 1}{' '}
                          </Link>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              </details>
            )
          );
        })}
      {!!suggested && review?.editable && (
        <button disabled={busy} onClick={apply}>
          {busy ? '正在核对并写入…' : `采用全部 ${suggested} 份归属建议`}
        </button>
      )}
    </section>
  );
}
