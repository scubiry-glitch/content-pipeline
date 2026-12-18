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
  onChange: (message: string) => void;
}) {
  const [revision, refresh] = useState(0);
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const result = useRead(
    useCallback(
      (signal: AbortSignal) => meetingNotesApi.scopeCandidates(signal),
      [revision],
    ),
  );
  // 手动重算：抽取受每日上限约束，没新会议时只是重新聚合；模型中断不影响已抽取的结果
  async function recompute() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const r = await meetingNotesApi.refreshScopeCandidates();
      setNotice(`已重新计算：本次抽取 ${r.extracted} 场会议，${r.candidates} 个待审候选` +
        (r.error ? `；模型中断，其余明天由调度器继续（${r.error}）` : ''));
      refresh((v) => v + 1);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }
  async function decide(id: string, action: string, target?: string) {
    setBusy(true);
    setError('');
    try {
      const result = await meetingNotesApi.decideCandidate(id, action, target || undefined);
      onChange(result.bound === undefined ? '候选已处理' :
        `已绑定 ${result.bound} 场，跳过 ${result.skipped} 场。已有项目、重复、暂缓或排除的归属保持不变。`);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="review-section candidates">
      <ReviewSummary title="新分组候选" icon="folder"
        count={result?.data && <><strong>{result.data.items.length}</strong> 个候选</>} />
      <div className="review-body">
        <div className="review-toolbar">
          <button className="review-button quiet refresh" disabled={busy} onClick={recompute}>重新计算候选</button>
        </div>
        {error && <p className="review-feedback" role="alert">{error}</p>}
        {notice && <p className="review-feedback" role="status">{notice}</p>}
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
                    {c.preview&&<p>去重后 {c.preview.sources} 份来源 · 新建时预计可关联 {c.preview.eligible} 场，跳过 {c.preview.skipped} 场
                      {c.preview.sources<2?'。来源可能重复，请先核对独立依据。':'。请核对业务边界，重复提及不能证明独立立项。'}</p>}
                    <ul>{c.meetings.map((m, i) => <li key={i}>{m}</li>)}</ul>
                  </details>
                  <label className="review-target">上级或别名所属分组
                    <select disabled={busy} value={target} onChange={e => setTargets({ ...targets, [c.id]: e.target.value })}>
                      <option value="">顶层</option>
                      {scopes[c.kind].filter(s => s.status !== 'archived').map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </label>
                  <div className="review-actions">
                    <button className="review-button primary" disabled={busy} onClick={() => decide(c.id, 'create', target)}>新建并绑定可用会议</button>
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
    </div>
  );
}
