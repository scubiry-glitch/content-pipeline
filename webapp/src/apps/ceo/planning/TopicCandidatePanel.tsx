import { useCallback, useEffect, useState } from 'react';
import { ceoPlanningApi, type ReviewTopic } from './planningApi';
const axisNames = { people: '人员', projects: '项目', knowledge: '知识' };
export function TopicCandidatePanel({ workspaceId, scopeId }: { workspaceId: string; scopeId: string | null }) {
  const [data, setData] = useState<{ available: boolean; items: ReviewTopic[] }>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  async function generate() {
    setBusy(true); setNotice(''); setError('');
    try {
      const res = await fetch('/api/v1/ceo/planning/topic-candidates/generate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId, scopeId }),
      });
      if (!res.ok) throw new Error('生成请求失败');
      const result = await res.json();
      const messages: Record<string, string> = { disabled: '当前工作区尚未启用模型候选。', failed: '模型生成失败，可以重试。',
        limited: '已达到今日调用额度。', in_flight: '已有相同任务正在生成。', candidate_limit: '待审候选已满，请先复核。' };
      setNotice((result.created ? `新增 ${result.created} 个候选议题。 ` : '') + (messages[result.status] ||
        (result.created ? '' : result.scopes ? '已检查近期问题，暂无新增候选。' : '暂无已启用的项目，请先建立项目并关联会议。')));
      setRevision(n => n + 1);
    } catch (e) { setError(e instanceof Error ? e.message : '生成请求失败'); } finally { setBusy(false); }
  }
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
      <button type="button" disabled={busy} onClick={generate}>{busy ? '处理中…' : '生成候选议题'}</button>
      {notice && <p role="status">{notice}</p>}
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
