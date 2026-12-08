import { useCallback, useEffect, useState } from 'react';
import { ceoPlanningApi, type ReviewTopic } from './planningApi';
const axisNames = { people: '人员', projects: '项目', knowledge: '知识' };
export function TopicCandidatePanel({ workspaceId, scopeId }: { workspaceId: string; scopeId: string | null }) {
  const [data, setData] = useState<{ available: boolean; items: ReviewTopic[] }>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [revision, setRevision] = useState(0);
  const load = useCallback(() => ceoPlanningApi.reviewTopics(workspaceId, scopeId), [workspaceId, scopeId]);
  useEffect(() => {
    let current = true;
    setData(undefined);
    setError('');
    load().then(
      (r) => {
        if (current) setData(r);
      },
      (e) => {
        if (current) setError(String(e.message ?? e));
      },
    );
    return () => {
      current = false;
    };
  }, [load, revision]);
  async function decide(topic: ReviewTopic, id: string, state: 'confirmed' | 'rejected') {
    setBusy(true);
    setError('');
    try {
      await ceoPlanningApi.decideTopic(workspaceId, topic, id, state);
      setRevision((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="今日待确认议题概念">
      <h2>今日待确认议题概念</h2>
      {error && (
        <p role="alert">
          {error} <button onClick={() => setRevision((n) => n + 1)}>重新加载</button>
        </p>
      )}
      {!data && !error && <p role="status">正在读取候选议题…</p>}
      {data && !data.available && <p>当前库尚未启用议题复核</p>}
      {data?.available && !data.items.length && <p>暂无待确认议题</p>}
      {data?.items.map((topic) => (
        <article key={topic.scopeId + topic.topicId}>
          <h3>
            {topic.name} · {topic.scopeName}
          </h3>
          {!!topic.axes.length && (
            <p>
              议题挂载位置 ·{' '}
              {topic.axes
                .map(
                  (a) =>
                    axisNames[a.axis] + '／' + a.name + (a.state === 'proposed' ? '（确认归属时启用）' : ''),
                )
                .join('、')}
            </p>
          )}
          <ul>
            {topic.questions.map((q) => (
              <li key={q.id}>
                {q.text} <small>{q.origin === 'rule' ? '名称或别名匹配' : '模型建议'}</small>{' '}
                <button
                  aria-label={'确认归属：' + q.text}
                  disabled={busy}
                  onClick={() => decide(topic, q.id, 'confirmed')}
                >
                  确认归属
                </button>{' '}
                <button
                  aria-label={'驳回归属：' + q.text}
                  disabled={busy}
                  onClick={() => decide(topic, q.id, 'rejected')}
                >
                  驳回归属
                </button>
              </li>
            ))}
          </ul>
        </article>
      ))}
    </section>
  );
}
