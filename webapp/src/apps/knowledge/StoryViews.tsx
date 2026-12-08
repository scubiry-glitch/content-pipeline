import { Link } from 'react-router-dom';
import { growthNames } from './graphApi';
import { sourceLabels, storyLink, type Detail, type StoryContext } from './storiesApi';
export const tabs = {
  overview: '概览',
  timeline: '时间线',
  causal: '因果图',
  members: '节点管理',
  five: '5W2H',
  consensus: '共识分歧',
  fact: '事实核查',
  docs: '相关文档',
  infographic: '信息图',
};
export type Tab = keyof typeof tabs;
const fiveLabels: Record<string, string> = {
  who: '谁',
  what: '做什么',
  when: '何时',
  where: '何地',
  why: '为什么',
  how: '如何做',
  howMuch: '多少',
};
const statuses: Record<string, string> = {
  verified: '已核实',
  questionable: '存疑',
  unverified: '待核查',
  disputed: '有争议',
};
export function DocLink({ id, title }: { id: string; title: string }) {
  return <Link to={'/assets/' + encodeURIComponent(id)}>{title || id}</Link>;
}
function SourceAnalysis({ data, tab }: { data: Detail; tab: 'five' | 'consensus' | 'fact' }) {
  const titles = new Map(data.members.filter((m) => m.kind === 'document').map((m) => [m.id, m.title]));
  const available = data.analysis.filter((a) =>
    tab === 'five'
      ? Object.keys(a.fiveW2H).length
      : tab === 'fact'
        ? a.claims.length
        : a.consensus.length + a.divergence.length + a.tensions.length,
  );
  if (!available.length) return <p>当前成员文档暂无{tabs[tab]}记录。</p>;
  return (
    <>
      {available.map((a) => (
        <section key={a.id} className="story-evidence">
          <h3>
            <DocLink id={a.id} title={titles.get(a.id) ?? a.id} />
          </h3>
          {tab === 'five' ? (
            <dl>
              {Object.entries(a.fiveW2H).map(([k, v]) => (
                <div key={k}>
                  <dt>{fiveLabels[k] ?? k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          ) : tab === 'fact' ? (
            <ul>
              {a.claims.map((c, i) => (
                <li key={i}>
                  <strong>{statuses[c.status] ?? c.status}</strong> · {c.claim}
                  {c.evidence && <p>{c.evidence}</p>}
                </li>
              ))}
            </ul>
          ) : (
            (['consensus', 'divergence', 'tensions'] as const).map(
              (k) =>
                a[k].length > 0 && (
                  <div key={k}>
                    <h4>{{ consensus: '共识', divergence: '分歧', tensions: '张力' }[k]}</h4>
                    <ul>
                      {a[k].map((v, i) => (
                        <li key={i}>{v}</li>
                      ))}
                    </ul>
                  </div>
                ),
            )
          )}
        </section>
      ))}
    </>
  );
}
function Causal({ data, ctx }: { data: Detail; ctx: StoryContext }) {
  const names = new Map(data.members.map((n) => [n.key, n.title]));
  return (
    <>
      <h3>线内时间关系</h3>
      {data.causality.steps.length ? (
        <ol className="story-flow">
          {data.causality.steps.map((step) => (
            <li key={step.at}>
              <time>{step.at.slice(0, 10)}</time>
              <ul>
                {step.eventIds.map((k) => (
                  <li key={k}>{names.get(k) ?? k}</li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      ) : (
        <p>成员尚无可排序的日期。</p>
      )}
      {data.causality.edges.length > 0 ? (
        <details>
          <summary>时序候选边（{data.causality.edges.length}）</summary>
          <ul>
            {data.causality.edges.map((e) => (
              <li key={JSON.stringify([e.from, e.to])}>
                {names.get(e.from)} → {names.get(e.to)} · {e.lagDays} 天
              </li>
            ))}
          </ul>
        </details>
      ) : (
        <p>当前证据未形成时序候选边。</p>
      )}
      <h3>线间关系</h3>
      {!data.handoffs.length && !data.relatedLines.length && <p>当前范围暂无可追溯的线间关系。</p>}
      <ul>
        {data.handoffs.map((h) => (
          <li key={h.from + h.to}>
            <Link to={storyLink(h.from, ctx)}>{h.fromLabel}</Link> →{' '}
            <Link to={storyLink(h.to, ctx)}>{h.toLabel}</Link> · 时序交接候选
          </li>
        ))}
        {data.relatedLines.map((l) => (
          <li key={l.key}>
            <Link to={storyLink(l.key, ctx)}>{l.label}</Link> · 共有 {l.shared} 个来源
          </li>
        ))}
      </ul>
    </>
  );
}
export function StoryView({
  data,
  tab,
  ctx,
}: {
  data: Detail;
  tab: Exclude<Tab, 'members' | 'overview' | 'infographic'>;
  ctx: StoryContext;
}) {
  if (tab === 'five' || tab === 'consensus' || tab === 'fact') return <SourceAnalysis data={data} tab={tab} />;
  if (tab === 'causal') return <Causal data={data} ctx={ctx} />;
  if (tab === 'docs')
    return data.documents.length ? (
      <ul>
        {data.documents.map((d) => (
          <li key={d.id}>
            <DocLink id={d.id} title={d.title} /> ·{' '}
            {d.relation === 'member' ? (
              '本线文档'
            ) : (
              <>
                {d.relation === 'shared' ? '共有来源' : '同一议题'} ·{' '}
                <Link to={storyLink(d.lineKey, ctx)}>{d.lineLabel}</Link>
              </>
            )}
          </li>
        ))}
      </ul>
    ) : (
      <p>当前可见范围内没有相关文档。</p>
    );
  const ordered = data.members
    .slice()
    .sort((a, b) => (a.at ?? '~').localeCompare(b.at ?? '~') || a.key.localeCompare(b.key));
  // Undated evidence follows dated evidence regardless of the locale's punctuation collation.
  const dated = ordered.filter((n) => !!n.at),
    undated = ordered.filter((n) => !n.at);
  return data.members.length ? (
    <>
      {[dated, undated].map(
        (group, i) =>
          group.length > 0 && (
            <section key={i}>
              <h3>{i ? '日期未记录' : '按时间排列'}</h3>
              <ol>
                {group.map((n) => (
                  <li key={n.key}>
                    {n.at && <time>{n.at.slice(0, 10)} · </time>}
                    {n.title} · {sourceLabels[n.kind]}
                  </li>
                ))}
              </ol>
            </section>
          ),
      )}
    </>
  ) : (
    <p>当前线还没有成员。</p>
  );
}
export function StoryOverview({ data }: { data: Detail }) {
  return (
    <div className="story-facts">
      <p>{[...data.subjectNames, data.topicLabel].filter(Boolean).join(' › ') || '待归属'}</p>
      <p>
        {growthNames[data.status]} · {data.memberCount} 个成员 · 信号评分 {data.signal.score5}/5
      </p>
      <p>{data.content.qualified ? '内容达标' : data.content.reasons.join('、') || '内容待核对'}</p>
    </div>
  );
}
