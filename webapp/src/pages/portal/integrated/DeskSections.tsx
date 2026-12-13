import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, CalendarClock, ChevronRight, CircleHelp, Clock3, FileText, Lightbulb, Mic2 } from 'lucide-react';
import { followUpLink } from '../../../apps/meeting/today/followUpLinks';
import { meetingTranscriptTurnLink, relationReviewLink } from '../../../shared/appLinks';
import { CEO_PRISM_ROOMS } from '../portalShared';
import type { DeskFeed } from './useDeskFeed';

type FeedProps = { feed: DeskFeed };

export function RecentChanges({ feed: { relations, loading, failed } }: FeedProps) {
  const unavailable = failed.some(s => s.endsWith('关系'));
  const pending = relations.find(r => r.status === 'proposed');
  const active = relations.find(r => r.status === 'active');
  const changes = pending && active ? [pending, active] : relations.slice(0, 2);
  return <section className="desk-changes">
    <div className="desk-heading">
      <h2>新发生的变化</h2>
      <Link to={relationReviewLink()}>跨会复核 <ArrowUpRight size={14} /></Link>
    </div>
    {!relations.length && <p className="desk-muted">{loading ? '正在查找跨会变化…' :
      unavailable ? '未能取得完整的跨会记录。' : '近期暂无可展示的跨会变化。'}</p>}
    {changes.map(r => <article className="desk-relation" key={r.id}>
      <div className="desk-meta">
        <span data-pending={r.status === 'proposed'}>{r.status === 'proposed' ? '待复核' : '已生效'}</span>
        {r.meetingTitle || '跨会关联'}{r.meetingDate && ' · ' + r.meetingDate.slice(5)}
      </div>
      <p>{r.srcText} <b>{r.relLabel || '关联'}</b> {r.dstText}</p>
      {r.quote && <blockquote>“{r.quote}”</blockquote>}
      <div className="desk-evidence">
        {r.meetingId && <Link to={meetingTranscriptTurnLink(r.meetingId, r.turn)}>查看原话 <ArrowUpRight size={13} /></Link>}
        {r.status === 'proposed' && <Link to={relationReviewLink(r.meetingId)}>去复核 <ChevronRight size={13} /></Link>}
      </div>
    </article>)}
  </section>;
}

const types = { all: '全部', meeting: '会议', document: '文档' };
type Source = keyof typeof types;

export function RecentInputs({ feed: { signals, loading, failed } }: FeedProps) {
  const [source, setSource] = useState<Source>('all');
  const items = signals.filter(s => source === 'all' || source === s.source).slice(0, 6);
  const unavailable = source === 'all' ? failed.includes('会议') || failed.includes('文档') : failed.includes(types[source]);
  return <section className="desk-inputs">
    <div className="desk-heading">
      <h2>近期会议与资料</h2>
      <div role="group" aria-label="内容类型">
        {(Object.keys(types) as Source[]).map(key =>
          <button key={key} aria-pressed={source === key} onClick={() => setSource(key)}>{types[key]}</button>)}
      </div>
    </div>
    {!items.length && <p className="desk-muted">{loading ? '正在读取…' :
      unavailable ? '暂时无法取得这部分内容。' : '最近的记录中还没有这类内容。'}</p>}
    {items.map(s => <Link key={s.key} className="desk-source" to={s.href}>
      {s.source === 'meeting' ? <Mic2 size={16} /> : <FileText size={16} />}
      <small>{types[s.source]}</small><span>{s.title}</span>
      <time dateTime={s.date}>{s.date?.slice(5)}</time>
      <ChevronRight size={14} />
    </Link>)}
  </section>;
}

function FollowUps({ feed: { stats, failed } }: FeedProps) {
  const rows = [
    ['overdue', '逾期承诺', stats?.commitments?.overdue, Clock3],
    ['due', '本周到期', stats?.commitments?.dueThisWeek, CalendarClock],
    ['unresolved', '长期未决问题', stats?.openQuestions?.longUnresolved, CircleHelp],
    ['judgments', '新增判断', stats?.newJudgments?.total, Lightbulb],
  ] as const;
  return <section className="desk-follow">
    <div className="desk-heading"><h2>待跟进</h2><Link to="/meeting/today">会议 <ArrowUpRight size={14} /></Link></div>
    {failed.includes('今日统计') && <p className="desk-muted">今日统计暂时不可用</p>}
    {rows.map(([key, label, n, Icon]) => <Link key={key} to={followUpLink(key)} className="desk-metric"
      data-overdue={key === 'overdue' && !!n}>
      <Icon size={16} />{label}<strong>{n ?? '—'}</strong><ChevronRight size={14} />
    </Link>)}
  </section>;
}

export function DeskRail({ feed, onWeek }: FeedProps & { onWeek: () => void }) {
  const agenda = feed.plan?.agenda;
  const done = agenda?.filter(a => a.state === 'done').length ?? 0;
  const segments = Math.min(24, agenda?.length ?? 0);
  const delegated = agenda?.filter(a => a.state === 'delegated').length;
  const projects = feed.plan?.weeklyReview.attentionSummary;
  return <aside className="desk-rail">
    <FollowUps feed={feed} />
    <section>
      <div className="desk-heading">
        <h2>本周安排</h2><button onClick={onWeek}>查看 <ChevronRight size={14} /></button>
      </div>
      {!!agenda?.length && <>
        <p className="desk-fraction"><b>{done}</b> / {agenda.length} 件已办结{!!delegated && <span>{delegated} 件待回报</span>}</p>
        <div className="desk-progress" aria-hidden="true">
          {Array.from({ length: segments }, (_, i) =>
            <i key={i} data-done={i < Math.round(done / agenda.length * segments)} />)}
        </div>
      </>}
      <p className="desk-muted">{!agenda ? (feed.failed.includes('规划') ? '安排暂时无法读取。' : '正在读取安排…') :
        !agenda.length ? '还没有本周安排，可以先添加一个目标。' : '个人安排与规划台同步。'}</p>
    </section>
    {!!projects?.length && <section>
      <div className="desk-heading"><h2>精力投入</h2><small>本周分配</small></div>
      {projects.slice(0, 4).map((project, i) => <div className="desk-project" key={project.projectId ?? i}>
        <div>{project.projectName}<span>{project.hours} h · {project.sharePct}%</span></div>
        <div><i style={{ width: Math.min(100, project.sharePct) + '%' }} /></div>
      </div>)}
    </section>}
    <section>
      <div className="desk-heading">
        <h2>经营全景</h2><Link to="/ceo/internal/ceo/panorama">全景画板 <ArrowUpRight size={14} /></Link>
      </div>
      <div className="desk-rooms">
        {CEO_PRISM_ROOMS.map(room => <Link key={room.key} to={room.to}>{room.label}<ArrowUpRight size={13} /></Link>)}
      </div>
    </section>
    <section>
      <div className="desk-heading"><h2>专家顾问</h2><Link to="/expert-library">专家库 <ArrowUpRight size={14} /></Link></div>
      <div className="desk-rooms">
        <Link to="/expert-chat">咨询专家 <ArrowUpRight size={13} /></Link>
        <Link to="/expert-debate">发起辩论 <ArrowUpRight size={13} /></Link>
      </div>
    </section>
  </aside>;
}
