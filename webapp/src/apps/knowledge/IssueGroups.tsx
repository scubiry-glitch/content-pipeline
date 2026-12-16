import type { Evidence, Line } from './StorylineBoard';

function timeline(issue: Line['issues'][number]) {
  const evolution = issue.evolution!;
  return issue.facts
    .flatMap((f) =>
      f.sources.map((s, index) => {
        const reasons = [s.kind];
        if (index > 0) reasons.push('repeat');
        if (s.kind === 'decision') {
          if (evolution.replacedIds.includes(s.id)) reasons.push('已被替代');
          else if (evolution.currentIds.includes(s.id)) reasons.push('当前有效');
          else if (['withdrawn', 'retracted', 'cancelled', 'canceled', 'dropped'].includes(s.state ?? ''))
            reasons.push('withdrawn');
        }
        if (!s.at) reasons.push('时间未标注');
        return { ...s, reasons };
      }),
    )
    .sort((a, b) => (a.at || '9999').localeCompare(b.at || '9999') || a.id.localeCompare(b.id));
}

export function IssueGroups({
  issues,
  Rows,
}: {
  Rows: React.ComponentType<{ facts: Evidence[] }>;
  issues: Line['issues'];
}) {
  const grouped = issues.filter(
    (i) => i.evolution || (i.facts.length > 1 && i.facts.some((f) => f.kind === 'decision')),
  );
  const other = issues.filter((i) => !grouped.includes(i));
  const count = (i: Line['issues'][number]) => i.facts.reduce((sum, f) => sum + f.sources.length, 0);
  const rows = (i: Line['issues'][number]) => (
    <>
      {i.facts.map((f) => (
        <div key={f.kind + f.id}>
          {f.sources.length > 1 ? (
            <details>
              <summary>
                {f.text} · {f.sources.length} 次提及
              </summary>
              <Rows facts={f.sources} />
            </details>
          ) : (
            <Rows facts={[f]} />
          )}
        </div>
      ))}
    </>
  );
  return (
    <>
      {grouped.length > 0 && (
        <section className="sl-topics">
          <strong>决策子议题（{grouped.length}）</strong>
          {grouped.map((i) => (
            <details key={i.key}>
              <summary>
                {i.label}{' '}
                <small>
                  · {i.evolution && `跨 ${i.evolution.meetingCount} 场会议 · `}
                  {count(i)} 条证据
                </small>
              </summary>
              {i.evolution ? (
                <>
                  <small>{i.evolution.replacedIds.length ? '含已被替代的决议' : '跨会证据记录'}</small>
                  <Rows facts={timeline(i)} />
                </>
              ) : (
                rows(i)
              )}
            </details>
          ))}
        </section>
      )}
      {other.length > 0 && (
        <details className="sl-other">
          <summary>
            {grouped.length ? '其他证据' : '原始证据'}（{other.reduce((sum, i) => sum + count(i), 0)}）
          </summary>
          {other.map((i) => (
            <section key={i.key}>
              {i.facts.length > 1 && <strong>{i.label}</strong>}
              {rows(i)}
            </section>
          ))}
        </details>
      )}
    </>
  );
}
