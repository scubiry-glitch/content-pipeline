import { useState } from 'react';
import { StorylinePages } from './StorylinePages';
import { Link } from 'react-router-dom';
import type { StorylineMemberItem as Member } from './storylinesModel';

// 只使用本线可见的证据，不按姓名归并，也不借用全库快照。
export function StorylineAxisPanel({ members, href }: {
  members: Member[];
  href: (kind: Member['kind'], id: string) => string;
}) {
  const names = (m: Member, role: 'person' | 'org') =>
    m.parties?.filter(p => p.role === role).map(p => p.name).join('、');
  const groups = [
    { title: '人员与责任',
      items: members.filter(m => m.ownerName || names(m, 'person')),
      prefix: (m: Member) => m.ownerName || names(m, 'person') },
    { title: '项目与相关方',
      items: members.filter(m => names(m, 'org') || (m.kind === 'meeting_question' && ['open','assigned','chronic'].includes(m.questionStatus ?? ''))),
      prefix: (m: Member) => names(m, 'org') || m.scopeNames?.join('、') || '待决问题' },
    { title: '可复用判断',
      items: members.filter(m => m.kind === 'meeting_signal' && m.signalType === 'judgment'),
      prefix: () => '' },
  ].filter(group => group.items.length);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState('');
  const active = groups.find(group => group.title === selected) ?? groups[0];
  if (!active) return null;
  return <section aria-label="三轴观察" className="kb-story-axes">
    <button type="button" aria-label="按类别查看证据" aria-expanded={open} onClick={() => setOpen(!open)}>
      按类别查看证据 <span aria-hidden="true">{open ? '−' : '+'}</span>
    </button>
    {open && <>
      <div className="kb-analysis-groups" role="group" aria-label="证据类别">
        {groups.map(group => <button type="button" key={group.title} aria-label={group.title}
          aria-pressed={active === group} onClick={() => setSelected(group.title)}>
          {group.title} · {group.items.length}
        </button>)}
      </div>
      <StorylinePages key={active.title} label={active.title} items={active.items} size={8}>
        {items => <ul>{items.map(m => (
          <li key={m.kind + '/' + m.id}>
            {active.prefix(m) && <strong>{active.prefix(m)} · </strong>}
            <Link to={href(m.kind, m.id)}>{m.title || '查看证据'}</Link>
          </li>
        ))}</ul>}
      </StorylinePages>
    </>}
  </section>;
}
