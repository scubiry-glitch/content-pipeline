import { useCallback, useState } from 'react';
import { meetingNotesApi, type ScopeSuggestion } from '../../api/meetingNotes';
import { Pending, useRead } from '../../apps/knowledge/useKnowledgeRead';

import { ReviewSummary } from './ReviewSummary';
import { Icon } from './_atoms';

export function SuggestionReview({ onChange }: { onChange: () => void }) {
  const [offset, page] = useState(0);
  const [revision, refresh] = useState(0);
  const [ids, select] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, report] = useState('');
  const result = useRead(
    useCallback(
      (signal: AbortSignal) =>
        meetingNotesApi.pendingSuggestions(offset, signal),
      [offset, revision],
    ),
  );
  const rows = result?.data?.items ?? [];
  const groups = new Map<string, ScopeSuggestion[]>();
  for (const row of rows) {
    const group = groups.get(row.meetingId);
    if (group) group.push(row);
    else groups.set(row.meetingId, [row]);
  }
  const total = result?.data?.suggestions;
  const more = total === undefined ? rows.length === 25 : offset + rows.length < total;
  const pageNumber = Math.floor(offset / 25) + 1;
  function changePage(next: number) {
    select([]);
    page(next);
  }
  const projects = rows.filter(
    (row) => ids.includes(row.id) && row.kind === 'project',
  );
  const conflict =
    new Set(projects.map((row) => row.meetingId)).size !== projects.length;

  async function decide(action: 'accept' | 'reject') {
    setBusy(true);
    const results = await Promise.allSettled(
      ids.map((id) => meetingNotesApi.decideSuggestion(id, action)),
    );
    const failures = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    report(
      `已处理 ${results.length - failures.length} 条` +
        (failures.length
          ? `，失败 ${failures.length} 条：${failures[0].reason}`
          : ''),
    );
    select([]);
    page(0);
    refresh((n) => n + 1);
    setBusy(false);
    onChange();
  }
  return (
    <details className="review-section">
      <ReviewSummary title="待确认分组建议" icon="layers" count={result?.data && <>
        {total !== undefined && <><strong>{total.toLocaleString('zh-CN')}</strong> 条建议<span className="review-separator">·</span></>}
        {result.data.meetings.toLocaleString('zh-CN')} 场会议
      </>} />
      <div className="review-body">
        <div className="review-toolbar">
          <span className="review-selection">已选 <strong>{ids.length}</strong> 条</span>
          <button className="review-button primary" disabled={busy || !ids.length || conflict} onClick={() => decide('accept')}>
            <Icon name="check" size={14} />采纳所选
          </button>
          <button className="review-button" disabled={busy || !ids.length} onClick={() => decide('reject')}>驳回所选</button>
          <button className="review-button quiet refresh" disabled={busy} onClick={() => {
            select([]); refresh(n => n + 1);
          }}>刷新</button>
        </div>
        {conflict && <p className="review-feedback" role="alert">同一场会议只能采纳一个项目。</p>}
        {message && <p className="review-feedback" role="status">{message}</p>}
        {!result?.data ? <Pending error={result?.error} /> : rows.length === 0 ? (
          <p className="review-empty">{offset ? '本页没有待审建议' : '目前没有待确认的分组建议'}</p>
        ) : (
          <div key={offset} className="review-list" role="region" aria-label="本页待审建议" tabIndex={0}>
            {Array.from(groups, ([meetingId, suggestions]) => (
              <article className="review-meeting" key={meetingId}>
                <header className="review-meeting-head">
                  <h3>{suggestions[0].meetingTitle || meetingId}</h3>
                  {suggestions[0].meetingDate && <time>{suggestions[0].meetingDate.slice(0, 10)}</time>}
                </header>
                {suggestions.map(row => (
                  <label className="review-option" key={row.id}>
                    <input type="checkbox" disabled={busy} checked={ids.includes(row.id)}
                      onChange={e => {
                        const checked = e.target.checked;
                        select(prev => checked ? [...prev, row.id] : prev.filter(id => id !== row.id));
                      }} />
                    <span className="review-option-copy">
                      <span className="review-option-title">
                        <span className={'review-kind ' + row.kind}>{row.kind === 'project' ? '项目' : '相关方'}</span>
                        <strong>{row.scopeName}</strong>
                      </span>
                      {row.reasons.length > 0 && <span className="review-reason">{row.reasons.map(r => r.text).join('；')}</span>}
                    </span>
                  </label>
                ))}
              </article>
            ))}
          </div>
        )}
        {(offset > 0 || more) && <nav className="review-pagination" aria-label="分组建议分页">
          <span>第 {pageNumber} 页{total !== undefined && ` / 共 ${Math.max(1, Math.ceil(total / 25))} 页`}</span>
          <button className="review-button" disabled={busy || !offset} onClick={() => changePage(offset - 25)}>上一页</button>
          <button className="review-button" disabled={busy || !more} onClick={() => changePage(offset + 25)}>下一页</button>
        </nav>}
      </div>
    </details>
  );
}
