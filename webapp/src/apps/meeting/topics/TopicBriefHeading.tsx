import type { CSSProperties } from 'react';
import type { TopicBrief, TopicDecisionItem } from '../v1Api';

const heading: CSSProperties = {
  margin: 0, fontFamily: 'var(--serif, Georgia, serif)', fontSize: 17,
  fontWeight: 600, lineHeight: 1.35, color: 'var(--ink, #111827)',
};
const description: CSSProperties = {
  margin: '5px 0 0', fontSize: 13, color: 'var(--ink-2, #475569)', lineHeight: 1.55,
};

function decisionDetail(decision: TopicDecisionItem) {
  const commitment = decision.commitments.find(c => c.state !== 'cancelled' && c.text.trim());
  return commitment?.text || decision.rationale;
}

export function TopicBriefHeading({ topic }: { topic: TopicBrief }) {
  const current = topic.decisions.filter(d => d.isCurrent && d.title.trim());
  const titleDecision = topic.decisions.find(d => d.title.slice(0, 140) === topic.title);
  if (current.length < 2) {
    const replacing = current.length === 1 && titleDecision && !titleDecision.isCurrent;
    const title = replacing ? current[0].title : topic.title;
    const summary = replacing ? decisionDetail(current[0]) : topic.summary;
    return <>
      <h3 style={heading}>{title}</h3>
      {summary && summary !== title && <p style={description}>{summary}</p>}
    </>;
  }

  const visible = current.slice(0, 3);
  return <>
    {!titleDecision && <>
      <h3 style={heading}>{topic.title}</h3>
      {topic.summary && topic.summary !== topic.title && <p style={description}>{topic.summary}</p>}
    </>}
    <ul aria-label="当前决议" style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 10 }}>
      {visible.map(decision => {
        const detail = decisionDetail(decision);
        return <li key={decision.id}>
          <h3 style={heading}>{decision.title}</h3>
          {detail && detail !== decision.title && <p style={description}>{detail}</p>}
        </li>;
      })}
    </ul>
    {current.length > visible.length && <p style={description}>{`另有 ${current.length - visible.length} 项当前决议`}</p>}
  </>;
}
