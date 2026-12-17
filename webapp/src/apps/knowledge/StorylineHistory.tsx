import { Link } from 'react-router-dom';
import type { Evidence, Line, Profile } from './StorylineBoard';
import { meetingTranscriptTurnLink } from '../../shared/appLinks';

export function DecisionLinks({ line }: { line: Line }) {
  if (line.brief || !line.decisionLinks?.length) return null;
  const facts = line.issues.flatMap((i) => i.facts.flatMap((f) => f.sources));
  const decisions = new Map(facts.filter((f) => f.kind === 'decision').map((f) => [f.id, f]));
  const labels = { based_on: '基于', reaffirms: '重申', same_as: '同一事项' };
  const links = line.decisionLinks.flatMap(({ id, priorId, rel }) => {
    const from = decisions.get(priorId),
      to = decisions.get(id);
    return from && to ? [{ from, to, rel }] : [];
  });
  if (!links.length) return null;
  function source(f: Evidence) {
    return f.meetingId ? (
      <Link to={meetingTranscriptTurnLink(f.meetingId, f.anchors?.[0])}>{f.text}</Link>
    ) : (
      f.text
    );
  }
  return (
    <details>
      <summary>跨会决策关系（{links.length}）</summary>
      <ul>
        {links.map(({ from, to, rel }) => (
          <li key={from.id + ':' + to.id + ':' + rel}>
            {links.some((l) => l.from.id === from.id && l.to.id !== to.id) && <b>分支 </b>}
            {links.some((l) => l.to.id === to.id && l.from.id !== from.id) && <b>汇合 </b>}
            {source(to)} · {labels[rel]} · {source(from)}
          </li>
        ))}
      </ul>
    </details>
  );
}
export function RoleHistory({ profile }: { profile: Profile }) {
  const last = new Map<string, string | null>();
  const changes = profile.history.filter((h) => {
    const project = JSON.stringify(h.projects);
    if (last.has(project) && (!h.role || h.role === last.get(project))) return false;
    last.set(project, h.role);
    return true;
  });
  return (
    <section>
      <strong>{profile.name}</strong>
      <ul>
        {changes.map((h) => (
          <li key={h.meetingId}>
            {h.date?.slice(0, 10)} {h.projects.join('、')} · {h.role ?? '首次提及'}
            {h.matched !== profile.name && <small>（{h.matched}）</small>}
            <Link to={meetingTranscriptTurnLink(h.meetingId)}> 原文</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
