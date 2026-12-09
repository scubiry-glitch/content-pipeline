import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { storiesApi, type StoryContext, type StorySummary, type SummaryEvidence } from './storiesApi';
import { Pending, useRead } from './useKnowledgeRead';
import { nodeLink } from '../../shared/appLinks';

const sectionTitles = {
  judgments: '判断',
  conclusions: '共识与结论',
  facts: '关键事实与原文摘录',
  fiveW2H: '5W2H',
  checks: '事实核查',
};
const labels: Record<string, string> = {
  who: '谁',
  what: '做什么',
  when: '何时',
  where: '何地',
  why: '为什么',
  how: '如何做',
  howMuch: '多少',
  verified: '已核实',
  unverified: '待核查',
  questionable: '存疑',
  disputed: '有争议',
};
const statusText = {
  evidence: '',
  generated: '已生成综合判断',
  cached: '已读取缓存的综合判断',
  disabled: '工作区未开启综述模型',
  limited: '今日综述调用额度已用完',
  empty: '暂无可用于综合的证据',
  in_flight: '同一份综述正在生成',
  failed: '生成失败，可查看现有来源或重试',
  changed: '目标或证据已变更，已重新读取当前资料',
};
type Props = { ctx: StoryContext; lineKey: string };

function EvidenceList({ items, ctx }: { items: SummaryEvidence[]; ctx: StoryContext }) {
  const [limit, setLimit] = useState(4);
  if (!items.length) return <p>暂无可引用的记录。</p>;
  return (
    <>
      <ul>
        {items.slice(0, limit).map((item, i) => (
          <li key={i}>
            <strong>{labels[item.label] ?? item.label}</strong> · {item.text}
            {item.detail && <p>{item.detail}</p>}{' '}
            <Link to={nodeLink(item.source.id, item.source.kind, ctx.scopeId)}>{item.source.title}</Link>
          </li>
        ))}
      </ul>
      {items.length > limit && (
        <button type="button" onClick={() => setLimit((n) => n + 20)}>
          查看更多来源（剩余 {items.length - limit} 条）
        </button>
      )}
    </>
  );
}

function SummaryBody({ ctx, lineKey }: Props) {
  const read = useCallback(
    (signal: AbortSignal) => storiesApi.summary(ctx, lineKey, 'GET', signal),
    [ctx, lineKey],
  );
  const initial = useRead(read);
  const [generated, setGenerated] = useState<StorySummary>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const data = generated ?? initial?.data?.data;
  const [unavailable, setUnavailable] = useState(false);
  async function generate() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      setGenerated((await storiesApi.summary(ctx, lineKey, 'POST')).data);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (/^(401|403|404):/.test(message)) setUnavailable(true);
      setError(message);
    } finally {
      setBusy(false);
    }
  }
  if (unavailable) return <p role="alert">{error}</p>;
  if (!data) return <Pending error={initial?.error} />;
  const { goal, sections, synthesis, coverage } = data;
  function statement(s: NonNullable<NonNullable<StorySummary['synthesis']>['judgment']>) {
    return (
      <>
        <p>{s.text}</p>
        <details>
          <summary>综合依据（{s.citations.length} 条）</summary>
          <EvidenceList items={s.citations} ctx={ctx} />
        </details>
      </>
    );
  }
  return (
    <section aria-label="故事线综述">
      <h3>故事线综述</h3>
      <h4>目标</h4>
      {goal.text ? (
        <p>
          {goal.confirmed ? '人工已确认' : '路由建议'} · {goal.text}
        </p>
      ) : synthesis?.goal ? (
        <>
          <p>模型建议，待确认</p>
          {statement(synthesis.goal)}
        </>
      ) : (
        <p>尚无目标。</p>
      )}
      {(Object.keys(sectionTitles) as (keyof typeof sectionTitles)[]).map((section) => {
        const s =
          section === 'judgments'
            ? synthesis?.judgment
            : section === 'conclusions'
              ? synthesis?.conclusion
              : null;
        const picks =
          section === 'facts' || section === 'fiveW2H' || section === 'checks'
            ? synthesis?.highlights[section]
            : null;
        return (
          <section key={section}>
            <h4>{sectionTitles[section]}</h4>
            {s && statement(s)}
            {picks?.length ? (
              <>
                <EvidenceList items={picks} ctx={ctx} />
                <details>
                  <summary>全部来源（{sections[section].length} 条）</summary>
                  <EvidenceList items={sections[section]} ctx={ctx} />
                </details>
              </>
            ) : (
              <EvidenceList items={sections[section]} ctx={ctx} />
            )}
          </section>
        );
      })}
      {coverage.available > 0 && (
        <p>
          模型取材覆盖 {coverage.sampledMembers}/{coverage.members} 个成员，{coverage.sampled}/
          {coverage.available} 条依据。
        </p>
      )}
      <button type="button" aria-label="生成综合判断" disabled={busy || !coverage.available} onClick={generate}>
        {busy ? '生成中…' : '生成综合判断'}
      </button>
      {statusText[data.status] && <p role="status">{statusText[data.status]}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
export function StorylineSummary(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-label={open ? '收起故事线综述' : '查看故事线综述'}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? '收起综述' : '查看故事线综述'}
      </button>
      {open && <SummaryBody {...props} />}
    </>
  );
}
