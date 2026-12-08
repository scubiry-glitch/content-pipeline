import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ViewMetaBar } from '../../../shared/ViewMetaBar';
import { storyLink } from '../../../shared/appLinks';
import { ceoPlanningApi } from './planningApi';

type Props = { workspaceId: string; scopeId: string | null };
const status = { covered: '已覆盖', partial: '弱覆盖', missing: '未覆盖' };
const anchorState: Record<string, string> = {
  reserved: '预留锚点',
  unknown: '未登记路由',
  unresolved: '概念归属待核对',
  active: '尚无故事线',
};
export function OkrCoveragePanel(props: Props) {
  return <Coverage key={props.workspaceId + '/' + (props.scopeId ?? '')} {...props} />;
}
function Coverage({ workspaceId, scopeId }: Props) {
  const [value, setValue] = useState<Awaited<ReturnType<typeof ceoPlanningApi.okrCoverage>>>();
  const [error, setError] = useState(''),
    [retry, setRetry] = useState(0),
    [gaps, setGaps] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    ceoPlanningApi.okrCoverage(workspaceId, scopeId, controller.signal).then(
      (res) => {
        if (!controller.signal.aborted) setValue(res);
      },
      (e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => controller.abort();
  }, [workspaceId, scopeId, retry]);
  const data = value?.data;
  return (
    <section className="planning-agenda" aria-label="OKR 覆盖度">
      <h2>OKR 覆盖度</h2>
      {error ? (
        <p role="alert">
          {error}{' '}
          <button
            onClick={() => {
              setError('');
              setRetry((r) => r + 1);
            }}
          >
            重试
          </button>
        </p>
      ) : !data ? (
        <p role="status">加载 OKR…</p>
      ) : (
        <>
          <p>
            共 {data.summary.total} 个 KR，已覆盖 {data.summary.covered} 个，弱覆盖 {data.summary.partial}{' '}
            个，未覆盖 {data.summary.missing} 个。
          </p>
          <p>
            故事线链接总数达到有效锚点数，且至少一条线有 3 个证据节点，即计为已覆盖。同一锚点可贡献多条链接。
          </p>
          <label>
            <input type="checkbox" checked={gaps} onChange={(e) => setGaps(e.target.checked)} /> 只看需补证据的
            KR
          </label>
          {!data.summary.total && <p>此工作区暂无已登记的 KR。</p>}
          {gaps && data.summary.total > 0 && data.summary.total === data.summary.covered && (
            <p>当前范围所有 KR 均已覆盖。</p>
          )}
          {data.objectives.map((o) => {
            const krs = o.krs.filter((kr) => !gaps || kr.status !== 'covered');
            return (
              krs.length > 0 && (
                <div className="plan-group" key={o.id}>
                  <h3>
                    {o.groupTitle} · {o.title}
                  </h3>
                  {o.target && <p>{o.target}</p>}
                  {krs.map((kr) => (
                    <details key={kr.id}>
                      <summary>
                        {kr.title} · {status[kr.status]}（{kr.linkCount} 条链接 / {kr.activeAnchors}{' '}
                        个有效锚点）
                      </summary>
                      <p>
                        {kr.target} · 有 {kr.strongLinks} 条线达到 3 个证据节点
                      </p>
                      <ul>
                        {kr.anchors.map((a) => (
                          <li key={a.id}>
                            {a.label}
                            {a.links.length ? (
                              <ul>
                                {a.links.map((l) => (
                                  <li key={l.key}>
                                    {l.preferred ? '首选' : '候选'} ·{' '}
                                    <Link to={storyLink(l.key, { scopeId: scopeId ?? undefined })}>
                                      {l.label}
                                    </Link>{' '}
                                    · {l.memberCount} 个证据节点
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              ' · ' + anchorState[a.state]
                            )}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ))}
                </div>
              )
            );
          })}
          <ViewMetaBar compact meta={value?.meta} />
        </>
      )}
    </section>
  );
}
