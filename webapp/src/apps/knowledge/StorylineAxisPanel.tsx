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
    { title: '人员与责任', empty: '暂无具名责任人或已确认的文档当事人',
      items: members.filter(m => m.ownerName || names(m, 'person')),
      prefix: (m: Member) => m.ownerName || names(m, 'person') },
    { title: '项目与相关方', empty: '暂无待决问题或已确认的机构',
      items: members.filter(m => names(m, 'org') || (m.kind === 'meeting_question' && ['open','assigned','chronic'].includes(m.questionStatus ?? ''))),
      prefix: (m: Member) => names(m, 'org') || m.scopeNames?.join('、') || '待决问题' },
    { title: '可复用判断', empty: '暂无可复用判断',
      items: members.filter(m => m.kind === 'meeting_signal' && m.signalType === 'judgment'),
      prefix: () => '' },
  ];
  return <section aria-label="三轴观察" className="kb-story-axes">
    {groups.map(({ title, empty, items, prefix }) => (
      <details key={title} open={items.length > 0 && items.length <= 3}>
        <summary>{title} · {items.length ? items.length + ' 条证据' : empty}</summary>
        {items.length > 0 && <ul>{items.map(m => (
          <li key={m.kind + '/' + m.id}>
            {prefix(m) && <strong>{prefix(m)} · </strong>}
            <Link to={href(m.kind, m.id)}>{m.title || '查看证据'}</Link>
          </li>
        ))}</ul>}
      </details>
    ))}
  </section>;
}
