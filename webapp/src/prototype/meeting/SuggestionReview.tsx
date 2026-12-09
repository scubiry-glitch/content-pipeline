import { useCallback, useState } from 'react';
import { meetingNotesApi } from '../../api/meetingNotes';
import { Pending, useRead } from '../../apps/knowledge/useKnowledgeRead';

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
    <details>
      <summary>
        待确认分组建议{result?.data && `（${result.data.meetings} 场会议）`}
      </summary>
      <fieldset disabled={busy}>
        {!result?.data ? (
          <Pending error={result?.error} />
        ) : rows.length === 0 ? (
          <p>本页没有待审建议</p>
        ) : (
          rows.map((row) => (
            <p key={row.id}>
              <label>
                <input
                  type="checkbox"
                  checked={ids.includes(row.id)}
                  onChange={(e) =>
                    select(
                      e.target.checked
                        ? [...ids, row.id]
                        : ids.filter((id) => id !== row.id),
                    )
                  }
                />
                {row.meetingTitle || row.meetingId} ·{' '}
                {row.kind === 'project' ? '项目' : '相关方'} · {row.scopeName}
                <small>　{row.reasons.map((r) => r.text).join('；')}</small>
              </label>
            </p>
          ))
        )}
        {conflict && <p>同一场会议只能采纳一个项目。</p>}
        <button
          disabled={!ids.length || conflict}
          onClick={() => decide('accept')}
        >
          采纳所选
        </button>
        <button disabled={!ids.length} onClick={() => decide('reject')}>
          驳回所选
        </button>
        <button
          disabled={!offset}
          onClick={() => {
            select([]);
            page(offset - 25);
          }}
        >
          上一页
        </button>
        <button
          disabled={rows.length < 25}
          onClick={() => {
            select([]);
            page(offset + 25);
          }}
        >
          下一页
        </button>
        <button
          onClick={() => {
            select([]);
            refresh((n) => n + 1);
          }}
        >
          刷新
        </button>
      </fieldset>
      <p role="status">{message}</p>
    </details>
  );
}
