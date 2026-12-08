import { useState, useCallback } from 'react';
import { sourceLabels, storiesApi, type Detail, type StoryContext } from './storiesApi';
import type { PivotSource } from './knowledgeApi';
import { Pending, useRead } from './useKnowledgeRead';
type EditProps = { ctx: StoryContext; data: Detail; reload: () => void };
function useSave({ ctx, data, reload }: EditProps) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function save(path: 'goal' | 'members', body: object) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await storiesApi.save(ctx, data.key, path, body);
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }
  return { busy, error, save };
}
export function GoalEditor(props: EditProps) {
  const { data, reload } = props;
  const [text, setText] = useState(data.goal.text);
  const { busy, error, save } = useSave(props);
  return (
    <section className="story-goal">
      <h3>故事线目标</h3>
      <p>{data.goal.confirmed ? '已确认' : data.goal.text ? '路由建议，待确认' : '尚无目标'}</p>
      {data.editable ? (
        <>
          <textarea
            rows={3}
            aria-label="故事线目标"
            value={text}
            maxLength={2000}
            onChange={(e) => setText(e.target.value)}
          />
          <button
            type="button"
            aria-label="确认目标"
            disabled={busy || !text.trim()}
            onClick={() => save('goal', { text: text.trim(), revision: data.goal.revision })}
          >
            {busy ? '保存中…' : '确认目标'}
          </button>
        </>
      ) : (
        <p>{data.goal.text}</p>
      )}
      {error && (
        <p role="alert">
          {error}{' '}
          <button type="button" aria-label="重新读取" onClick={reload}>
            重新读取
          </button>
        </p>
      )}
    </section>
  );
}
function Candidates({
  ctx,
  kind,
  search,
  select,
}: {
  ctx: StoryContext;
  kind: PivotSource;
  search: string;
  select: (id: string) => void;
}) {
  const read = useCallback(
    (s: AbortSignal) => storiesApi.candidates(ctx, kind, search, s),
    [ctx, kind, search],
  );
  const result = useRead(read);
  if (!result?.data) return <Pending error={result?.error} />;
  const page = result.data.data;
  return page.items.length ? (
    <ul aria-label="可选来源">
      {page.items.map((n) => (
        <li key={n.id}>
          <button type="button" onClick={() => select(n.id)}>
            {n.title} · {n.id}
          </button>
        </li>
      ))}
    </ul>
  ) : (
    <p>没有匹配的可见来源。</p>
  );
}
export function MemberEditor(props: EditProps) {
  const { ctx, data } = props;
  const { busy, error, save } = useSave(props);
  const [kind, setKind] = useState<PivotSource>('document'),
    [id, setId] = useState(''),
    [search, setSearch] = useState('');
  return (
    <>
      {data.editable && (
        <fieldset disabled={busy}>
          <legend>纳入来源</legend>
          <label>
            来源类型{' '}
            <select
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as PivotSource);
                setId('');
              }}
            >
              {Object.entries(sourceLabels).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            查找来源 <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          {search.trim() && (
            <Candidates
              ctx={ctx}
              kind={kind}
              search={search.trim()}
              select={(v) => {
                setId(v);
                setSearch('');
              }}
            />
          )}
          <label>
            来源 ID <input aria-label="来源 ID" value={id} onChange={(e) => setId(e.target.value)} />
          </label>
          <button
            type="button"
            aria-label="纳入本线"
            disabled={!id.trim()}
            onClick={() => save('members', { kind, id: id.trim(), included: true })}
          >
            纳入本线
          </button>
        </fieldset>
      )}
      {error && <p role="alert">{error}</p>}
      {data.members.length ? (
        <ul>
          {data.members.map((n) => (
            <li key={n.key}>
              {n.title} · {sourceLabels[n.kind]} <small>{n.id}</small>
              {data.editable && (
                <button
                  type="button"
                  aria-label={'移出 ' + n.title}
                  disabled={busy}
                  onClick={() => save('members', { kind: n.kind, id: n.id, included: false })}
                >
                  移出本线
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>当前线还没有成员。</p>
      )}
    </>
  );
}
