import { useState, useCallback } from 'react';
import { meetingNotesApi } from '../../api/meetingNotes';
import { useRead, Pending } from '../../apps/knowledge/useKnowledgeRead';

import { ReviewSummary } from './ReviewSummary';

type Scope = { id: string; name: string; status?: string };
export function CandidateReview({
  scopes,
  onChange,
}: {
  scopes: Record<'project' | 'client', Scope[]>;
  onChange: () => void;
}) {
  const [revision, refresh] = useState(0);
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const result = useRead(
    useCallback(
      (signal: AbortSignal) => meetingNotesApi.scopeCandidates(signal),
      [revision],
    ),
  );
  async function decide(id: string, action: string, target?: string) {
    setBusy(true);
    setError('');
    try {
      await meetingNotesApi.decideCandidate(id, action, target || undefined);
      refresh((v) => v + 1);
      onChange();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="review-section candidates">
      <ReviewSummary title="新分组候选" icon="folder"
        count={result?.data && <><strong>{result.data.items.length}</strong> 个候选</>} />
      <div className="review-body">
        {error && <p className="review-feedback" role="alert">{error}</p>}
        {!result?.data ? <Pending error={result?.error} /> : !result.data.items.length ? (
          <p className="review-empty">目前没有新分组候选</p>
        ) : (
          <div className="review-list" role="region" aria-label="待审新分组" tabIndex={0}>
            {result.data.items.map(c => {
              const target = targets[c.id] ?? c.parentId ?? '';
              return (
                <article className="review-meeting" key={c.id}>
                  <header className="review-meeting-head">
                    <span className={'review-kind ' + c.kind}>{c.kind === 'project' ? '项目' : '相关方'}</span>
                    <h3>{c.name}</h3>
                  </header>
                  <details className="review-evidence">
                    <summary>{c.meetings.length} 场证据会议</summary>
                    <ul>{c.meetings.map((m, i) => <li key={i}>{m}</li>)}</ul>
                  </details>
                  <label className="review-target">上级或别名所属分组
                    <select disabled={busy} value={target} onChange={e => setTargets({ ...targets, [c.id]: e.target.value })}>
                      <option value="">顶层</option>
                      {scopes[c.kind].filter(s => s.status !== 'archived').map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </label>
                  <div className="review-actions">
                    <button className="review-button primary" disabled={busy} onClick={() => decide(c.id, 'create', target)}>新建并绑定证据会议</button>
                    <button className="review-button" disabled={busy || !target} onClick={() => decide(c.id, 'alias', target)}>作为别名并绑定</button>
                    <button className="review-button" disabled={busy} onClick={() => decide(c.id, 'theme')}>转为议题候选</button>
                    <button className="review-button quiet" disabled={busy} onClick={() => decide(c.id, 'reject')}>驳回</button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </details>
  );
}
