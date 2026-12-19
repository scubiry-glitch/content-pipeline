import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { nodeLink } from '../../shared/appLinks';
import { knowledgeRequest, type PivotSource } from './knowledgeApi';
import './angles.css';

interface Stat {
  id: string;
  label: string;
  priority: number;
  matched: number;
  selected: number;
  overlap: number;
  last: string | null;
}
interface Result {
  stats: Stat[];
  total: number;
  samples: {
    id: string;
    kind: PivotSource;
    title: string;
    at: string | null;
    rules: { id: string; label: string; selected: boolean; why: string }[];
    assigned: { key: string; label: string; reason: string }[];
  }[];
  impact?: {
    priority?: number;
    same: number;
    partial: number;
    moved: number;
    lost: number;
    gained: number;
    before: number;
    after: number;
    indexAdded: number;
    indexLost: number;
    krIds: string[];
    affected: { key: string; label: string; current: boolean; indexChange: string | null }[];
  };
}
export function RouteImpact({
  workspaceId,
  scopeId,
  line,
}: {
  workspaceId: string;
  scopeId?: string;
  line?: string;
}) {
  const [rule, choose] = useState('');
  const [priority, simulate] = useState<number>();
  const [offset, more] = useState(0);
  const [data, setData] = useState<Result>();
  const [error, setError] = useState(false);
  const [retry, reload] = useState(0);
  useEffect(() => {
    const c = new AbortController();
    const p = new URLSearchParams({ workspaceId, offset: String(offset) });
    if (scopeId) p.set('scopeId', scopeId);
    if (line) p.set('line', line);
    if (priority !== undefined) p.set('priority', String(priority));
    if (rule) p.set('rule', rule);
    setData(undefined);
    setError(false);
    knowledgeRequest<{ data: Result }>('/knowledge/storylines/route-impact?' + p, 'GET', c.signal)
      .then((r) => {
        if (!c.signal.aborted) setData(r.data);
      })
      .catch(() => {
        if (!c.signal.aborted) setError(true);
      });
    return () => c.abort();
  }, [rule, priority, line, workspaceId, scopeId, offset, retry]);
  const url = (key: string) =>
    '/kb/storylines?' + new URLSearchParams({ line: key, ...(scopeId ? { scopeId } : {}) });
  const impact = data?.impact;
  const select = (id: string) => {
    simulate(undefined);
    choose(id);
    more(0);
  };
  return (
    <section className="kb-rule-panel">
      <header>
        <strong>{line ? '本线归属依据' : '规则效果与冲突复核'}</strong>
        {rule && <button onClick={() => select('')}>返回全部</button>}
      </header>
      {error ? (
        <p role="alert">
          无法读取当前归属。<button onClick={() => reload((n) => n + 1)}>重试</button>
        </p>
      ) : !data ? (
        <p role="status">{rule ? '正在模拟规则变化，保留人工决定与历史成员…' : '正在核对可见证据…'}</p>
      ) : (
        <>
          {!data.stats.length ? (
            <p>当前工作区没有生效的路由规则。故事线仍可依据跨会证据自由生长。</p>
          ) : (
            <>
              <p>按当前可见来源重算。多条规则同时匹配时，可能由优先级选出一条，也可能允许并行归属。</p>
              {!line && (
                <div className="kb-impact-table">
                  <table>
                    <thead>
                      <tr>
                        {['规则', '优先级', '匹配', '选中', '多规则匹配', '最近选中来源', '操作'].map((k) => (
                          <th key={k}>{k}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data.stats
                        .filter((s) => !rule || s.id === rule)
                        .map((s) => (
                          <tr key={s.id}>
                            <td>{s.label}</td>
                            <td>{s.priority}</td>
                            <td>{s.matched}</td>
                            <td>{s.selected}</td>
                            <td>{s.overlap}</td>
                            <td>{s.last?.slice(0, 10) ?? '暂无'}</td>
                            <td>
                              <button
                                disabled={!!rule && priority === undefined}
                                onClick={() => select(s.id)}
                              >
                                模拟停用
                              </button>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
          {impact && (
            <article>
              <strong>
                {impact.priority === undefined ? '模拟停用' : '模拟优先级改为 ' + impact.priority} ·
                未改动配置
              </strong>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  simulate(Number(new FormData(e.currentTarget).get('priority')));
                  more(0);
                }}
              >
                <label>
                  试调优先级{' '}
                  <input
                    name="priority"
                    type="number"
                    min={-1000000}
                    max={1000000}
                    required
                    defaultValue={impact.priority ?? data.stats.find((s) => s.id === rule)?.priority}
                  />
                </label>
                <button type="submit">预览调整</button>
              </form>
              <div>
                去重来源　原归属不变 {impact.same}　部分变化 {impact.partial}　转线 {impact.moved}　失去归属{' '}
                {impact.lost}　新增归属 {impact.gained}
              </div>
              <div>
                成员关系 {impact.before} → {impact.after}　索引新增 {impact.indexAdded} · 退出{' '}
                {impact.indexLost}　引用该规则的关键结果 {impact.krIds.length}
              </div>
              {!!impact.krIds.length && <div>{impact.krIds.join('、')}</div>}
              <details>
                <summary>成员发生变化的故事线 · {impact.affected.length}</summary>
                {impact.affected.map((a) => (
                  <div key={a.key}>
                    {a.current ? <Link to={url(a.key)}>{a.label}</Link> : a.label + '（预览新增）'}
                    {a.indexChange && ' · ' + a.indexChange + '索引'}
                  </div>
                ))}
              </details>
            </article>
          )}
          <h4>
            {line ? '本线证据' : rule ? '当前匹配来源' : '多规则匹配来源'} · {data.total}
          </h4>
          {data.samples.map((n) => (
            <article key={n.kind + n.id}>
              <Link to={nodeLink(n.id, n.kind, scopeId)}>{n.title}</Link>
              {n.rules.map((r) => (
                <div key={r.id}>
                  {r.selected ? '选中' : '未选中'} · {r.label} · {r.why}
                </div>
              ))}
              {n.assigned.map((a) => (
                <div key={a.key}>
                  归入 <Link to={url(a.key)}>{a.label}</Link> · {a.reason}
                </div>
              ))}
              {!n.assigned.length && <div>当前未归线</div>}
            </article>
          ))}
          {data.total > 30 && (
            <footer>
              <button disabled={!offset} onClick={() => more(offset - 30)}>
                上一页
              </button>
              {offset + 1}–{offset + data.samples.length} / {data.total}
              <button disabled={offset + 30 >= data.total} onClick={() => more(offset + 30)}>
                下一页
              </button>
            </footer>
          )}
        </>
      )}
    </section>
  );
}
