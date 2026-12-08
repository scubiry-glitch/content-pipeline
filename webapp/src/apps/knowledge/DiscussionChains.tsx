import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { ViewMetaBar } from '../../shared';
import { storyLink, type StoryContext } from './storiesApi';
import { timelineApi, type Chain, type ChainEvent } from './timelineApi';
import { Pending, useRead } from './useKnowledgeRead';

function EventDetails({ item }: { item: ChainEvent }) {
  const sections = [
    ['新增事实', item.facts],
    ['决定', item.decisions],
    ['行动', item.actions],
    ['关联前因', item.causedBy],
    ['关联后续', item.ledTo],
  ] as const;
  return (
    <article>
      <h4>
        <time>{item.at?.slice(0, 10) ?? '日期未记录'}</time> · {item.event || '讨论进展'}
      </h4>
      {item.summary && <p>{item.summary}</p>}
      {sections
        .filter(([, v]) => v.length)
        .map(([label, values]) => (
          <div key={label}>
            <strong>{label}</strong>
            <ul>
              {values.map((v, i) => (
                <li key={i}>{v}</li>
              ))}
            </ul>
          </div>
        ))}
      {item.viewpoints.map((v, i) => (
        <p key={i}>{[v.author, v.stance, v.content].filter(Boolean).join(' · ')}</p>
      ))}
      {item.tension && <p>分歧 · {item.tension}</p>}
      {item.perspectiveShift && <p>观点变化 · {item.perspectiveShift}</p>}
      {item.expertReview && (
        <p>点评 · {[item.expertReview.author, item.expertReview.comment].filter(Boolean).join(' · ')}</p>
      )}
      {item.tracking.map((t, i) => (
        <div key={i}>
          <strong>决策追踪 · {t.decision}</strong>
          {t.rationale && <p>{t.rationale}</p>}
          {(t.expectedDate || t.expectedOutcome) && (
            <p>预期 · {[t.expectedDate, t.expectedOutcome].filter(Boolean).join(' · ')}</p>
          )}
          {(t.verifiedDate || t.actualOutcome) && (
            <p>核对 · {[t.verifiedDate, t.actualOutcome].filter(Boolean).join(' · ')}</p>
          )}
        </div>
      ))}
    </article>
  );
}
function ChainSources({ chain, ctx }: { chain: Chain; ctx: StoryContext }) {
  return (
    <p>
      {chain.groupId && <span>群 {chain.groupId} · </span>}讨论 {chain.id}{' '}
      {chain.lines.map((l) => (
        <Link key={l.key} to={storyLink(l.key, { ...ctx, source: 'discussion' })}>
          {l.label}
        </Link>
      ))}
    </p>
  );
}
export function DiscussionChains({
  ctx,
  selectedId,
  ruleId,
  selectRule,
}: {
  ctx: StoryContext;
  selectedId: string | null;
  ruleId: string;
  selectRule: (rule: string) => void;
}) {
  const read = useCallback((s: AbortSignal) => timelineApi.chains(ctx, s), [ctx]);
  const result = useRead(read);
  const [stream, setStream] = useState(false),
    [group, setGroup] = useState('');
  if (!result?.data) return <Pending error={result?.error} />;
  const { data, meta } = result.data;
  const groups = [...new Set(data.chains.flatMap((c) => c.groupId ?? []))].sort();
  const chains = data.chains.filter(
    (c) =>
      (!group || group === c.groupId) &&
      (!selectedId || selectedId === c.id) &&
      (!ruleId || c.ruleIds.includes(ruleId)),
  );
  const events = chains
    .flatMap((c) => c.entries.map((e) => ({ c, e })))
    .sort(
      (a, b) =>
        (b.e.at ?? '').localeCompare(a.e.at ?? '') || a.c.id.localeCompare(b.c.id) || a.e.ordinal - b.e.ordinal,
    );
  return (
    <>
      <ViewMetaBar meta={meta} compact />
      <div className="axis-controls">
        <label>
          自动规则{' '}
          <select aria-label="时间链规则" value={ruleId} onChange={(e) => selectRule(e.target.value)}>
            <option value="">全部</option>
            {data.rules.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          群{' '}
          <select aria-label="讨论群" value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value="">全部</option>
            {groups.map((g) => (
              <option key={g}>{g}</option>
            ))}
          </select>
        </label>
        <button type="button" aria-label="按讨论查看" aria-pressed={!stream} onClick={() => setStream(false)}>
          按讨论查看
        </button>
        <button type="button" aria-label="按日期查看" aria-pressed={stream} onClick={() => setStream(true)}>
          按日期查看
        </button>
      </div>
      {!chains.length ? (
        <p role="status">当前范围暂无讨论时间链。</p>
      ) : stream ? (
        <ol>
          {events.map(({ c, e }) => (
            <li key={JSON.stringify([c.id, e.ordinal])}>
              <h3>{c.title}</h3>
              <ChainSources chain={c} ctx={ctx} />
              <EventDetails item={e} />
            </li>
          ))}
        </ol>
      ) : (
        chains.map((c) => (
          <section className="time-chain" key={c.id}>
            <h3>{c.title}</h3>
            <ChainSources chain={c} ctx={ctx} />
            <ol>
              {c.entries.map((e) => (
                <li key={e.ordinal}>
                  <EventDetails item={e} />
                </li>
              ))}
            </ol>
          </section>
        ))
      )}
    </>
  );
}
