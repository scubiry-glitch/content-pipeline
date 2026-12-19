import { graphStatus } from '../../api/subjectIdentity';
import { useCallback, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { meetingNotesApi as api } from '../../api/meetingNotes';
import type { SubjectKind } from '../../api/scopeFollow';
import { useRead } from '../../apps/knowledge/useKnowledgeRead';
import { useViewCache } from '../../shared/viewCache';
import { Subject } from './SubjectHistory';
import './SubjectDirectory.css';

const labels = { person: '人物', project: '项目', organization: '机构' };
export function SubjectDirectory() {
  const cache = useViewCache();
  return <Directory key={cache?.scopeKey} />;
}
function Directory() {
  const [params, set] = useSearchParams();
  const raw = params.get('kind');
  const kind: SubjectKind = raw === 'project' || raw === 'organization' ? raw : 'person';
  const id = params.get('id');
  const [q, search] = useState('');
  const [offset, page] = useState(0);
  const [revision, reload] = useState(0);
  const result = useRead(
    useCallback(
      (signal: AbortSignal) => api.subjects(kind, q.trim(), offset, signal),
      [kind, q, offset, revision],
    ),
  );
  const data = result?.data?.data;
  function pick(next: SubjectKind) {
    set({ kind: next });
    search('');
    page(0);
  }
  return (
    <section className="mn-subjects">
      <header>
        <Link to="/meeting/people-roster">人物花名册 →</Link>
        <Link to="/kb/routes?kind=entity">主体审核与别名 →</Link>
        <h1>主体履历</h1>
        <p>按会议追溯项目关联、角色和交接记录。推断与人工确认分别标注。</p>
      </header>
      <nav aria-label="主体类型">
        {(Object.keys(labels) as SubjectKind[]).map((k) => (
          <button key={k} aria-pressed={kind === k} onClick={() => pick(k)}>
            {labels[k]}
          </button>
        ))}
      </nav>
      <div className="subject-layout">
        <aside>
          <input
            type="search"
            aria-label="搜索名称或别名"
            maxLength={100}
            placeholder={'搜索' + labels[kind] + '名称或别名'}
            value={q}
            onChange={(e) => {
              search(e.target.value);
              page(0);
              if (id) set({ kind }, { replace: true });
            }}
          />
          {!data ? (
            result?.error ? (
              <p role="alert">
                目录读取失败 <button onClick={() => reload(revision + 1)}>重试</button>
              </p>
            ) : (
              <p role="status">正在读取…</p>
            )
          ) : (
            <>
              <small>
                {data.total} 个{labels[kind]}
              </small>
              {!data.total && (
                <p>
                  {q
                    ? '没有匹配的名称或别名'
                    : kind === 'organization'
                      ? '暂无已确认的公司或机构。相关方分组不会自动成为机构。'
                      : '暂无可选主体'}
                </p>
              )}
              <div className="subject-choices">
                {data.items.map((o) => (
                  <button key={o.id} aria-pressed={o.id === id} onClick={() => set({ kind, id: o.id })}>
                    {o.name}
                    <small>
                      {o.aliases.slice(0, 2).join(' · ')} · {o.id.slice(0, 8)}
                      {o.identity?.graph && ' · ' + graphStatus(o.identity)}
                    </small>
                  </button>
                ))}
              </div>
              {(data.total > 25 || offset > 0) && (
                <footer>
                  <button disabled={!offset} onClick={() => page(offset - 25)}>
                    上一页
                  </button>{' '}
                  {offset / 25 + 1} / {Math.ceil(data.total / 25)}{' '}
                  <button disabled={offset + 25 >= data.total} onClick={() => page(offset + 25)}>
                    下一页
                  </button>
                </footer>
              )}
            </>
          )}
        </aside>
        <div className="subject-events">
          {id ? (
            <Subject key={kind + id} kind={kind} id={id} />
          ) : (
            <p>选择一个{labels[kind]}，查看可追溯的会议记录。</p>
          )}
        </div>
      </div>
    </section>
  );
}
