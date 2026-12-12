import { Link } from 'react-router-dom';
import { meetingDetailLink, meetingTranscriptTurnLink } from '../../../shared/appLinks';

import type { EvidenceCitation, ProfileEvidence } from '../v1Api';

export function EvidenceSources({ sources }: { sources: EvidenceCitation[] }) {
  return <div>{sources.map(source => <div key={source.meetingId} style={{ margin: '6px 0' }}>
    <Link to={meetingTranscriptTurnLink(source.meetingId)}>{source.title}</Link>
    {source.date && !source.title.includes(source.date) && <small> · {source.date}</small>}
    {source.excerpts.map(e => <div key={e.line} style={{ marginLeft: 12, overflowWrap: 'anywhere' }}>
      <small>原文第 {e.line} 行</small>　{e.text}
    </div>)}
  </div>)}</div>;
}

export function IdentityEvidence({ evidence }: { evidence?: ProfileEvidence }) {
  if (!evidence || !(evidence.facts.length || evidence.attendance.length)) return null;
  return <section aria-label="身份依据">
    <h2 style={{ fontSize: 18 }}>身份依据</h2>
    {evidence.facts.map((f, i) => <details key={i} style={{ margin: '6px 0' }}>
      <summary>{f.field} · {f.value}　<small>{f.state === 'verified' ? f.sources.length + ' 份原文' : '依据已变化，待复核'}</small></summary>
      <EvidenceSources sources={f.sources} />
    </details>)}
    {evidence.attendance.length > 0 && <details style={{ marginTop: 10 }}>
      <summary>已确认参会 · {evidence.attendance.length} 场</summary>
      {evidence.attendance.map(m => <div key={m.meetingId} style={{ margin: '8px 0' }}>
        <Link to={meetingDetailLink(m.meetingId)}>{m.title}</Link> · {m.labels.join('、')}
        {m.sources.length ? <details><summary>查看原文</summary><EvidenceSources sources={m.sources} /></details> : <small> · 名册确认</small>}
      </div>)}
    </details>}
  </section>;
}
