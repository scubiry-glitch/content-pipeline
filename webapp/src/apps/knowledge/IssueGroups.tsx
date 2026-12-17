import {BusinessBrief} from './BusinessBrief';
import { basisLabel } from './IssueReview';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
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
  target,
  issueLink,
  Rows,
}: {
  target: string | null;
  issueLink: (id: string) => string;
  Rows: React.ComponentType<{ facts: Evidence[] }>;
  issues: Line['issues'];
}) {
  const matches = target
    ? issues.filter((i) => i.issueId === target || i.issueAliases?.includes(target))
    : [];
  const selected = matches.length === 1 ? matches[0] : undefined;
  const focus = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (target && selected) focus.current?.scrollIntoView?.({ block: 'nearest' });
  }, [target, selected?.key]);
  const grouped = issues.filter(
    (i) =>
      i === selected ||
      i.basis?.length ||
      i.evolution ||
      i.brief?.events.some(e=>e.cross) ||
      (i.facts.length > 1 && i.facts.some((f) => f.kind === 'decision')),
  );
  const other = issues.filter((i) => !grouped.includes(i));
  const count = (i: Line['issues'][number]) => i.facts.reduce((sum, f) => sum + f.sources.length, 0);
  const meetings = (i: Line['issues'][number]) =>
    new Set(i.facts.flatMap((f) => f.sources.flatMap((s) => s.meetingId ?? []))).size;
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
      {target && !selected && <p role="status">当前范围内无法定位该子议题。</p>}
      {grouped.length > 0 && (
        <section className="sl-topics">
          <strong>
            {grouped.some((i) => !i.facts.some((f) => f.kind === 'decision')) ? '相关子议题' : '决策子议题'}（
            {grouped.length}）
          </strong>
          {grouped.map((i) => (
            <details key={i.key} ref={selected === i ? focus : undefined} open={selected === i}>
              <summary>
                {i.label}{' '}
                <small>
                  · {meetings(i) > 1 && `跨 ${meetings(i)} 场会议 · `}
                  {count(i)} 条证据
                </small>
              </summary>
              {!!i.basis?.length && <small>组合依据为{basisLabel(i.basis)}，各项事实独立保留。</small>}
              {i.issueId && <Link to={issueLink(i.issueId)}>子议题链接</Link>}
              {i.brief && <BusinessBrief title="子议题摘要" brief={i.brief} facts={i.facts.flatMap(f=>f.sources)} />}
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
