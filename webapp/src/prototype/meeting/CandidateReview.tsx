import { useState, useCallback } from 'react';
import { meetingNotesApi } from '../../api/meetingNotes';
import { useRead, Pending } from '../../apps/knowledge/useKnowledgeRead';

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
    <details>
      <summary>
        新分组候选{result?.data && `（${result.data.items.length}）`}
      </summary>
      {error && <p role="alert">{error}</p>}
      {!result?.data ? (
        <Pending error={result?.error} />
      ) : !result.data.items.length ? (
        <p>暂无候选</p>
      ) : (
        result.data.items.map((c) => {
          const target = targets[c.id] ?? c.parentId ?? '';
          return (
            <fieldset key={c.id} disabled={busy}>
              <legend>
                {c.kind === 'project' ? '项目' : '相关方'} · {c.name}
              </legend>
              <details>
                <summary>{c.meetings.length} 场证据会议</summary>
                <ul>
                  {c.meetings.map((m, i) => (
                    <li key={i}>{m}</li>
                  ))}
                </ul>
              </details>
              <label>
                上级或别名所属分组{' '}
                <select
                  value={target}
                  onChange={(e) =>
                    setTargets({ ...targets, [c.id]: e.target.value })
                  }
                >
                  <option value="">顶层</option>
                  {scopes[c.kind]
                    .filter((s) => s.status !== 'archived')
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                </select>
              </label>
              <button onClick={() => decide(c.id, 'create', target)}>
                新建并绑定证据会议
              </button>
              <button
                disabled={!target}
                onClick={() => decide(c.id, 'alias', target)}
              >
                作为别名并绑定
              </button>
              <button onClick={() => decide(c.id, 'theme')}>
                转为议题候选
              </button>
              <button onClick={() => decide(c.id, 'reject')}>驳回</button>
            </fieldset>
          );
        })
      )}
    </details>
  );
}
