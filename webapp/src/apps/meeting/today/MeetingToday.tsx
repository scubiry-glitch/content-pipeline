import { CommitmentTrace } from '../../../shared/CommitmentTrace';
import {ScopeInbox} from '../../../prototype/meeting/ScopeInbox';
import { CalendarDays, ChevronRight, CircleHelp, Clock3, Lightbulb } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import type { MeetingTodayBucket, MeetingTodayItem, MeetingTodayStats } from '../../../api/meetingNotes';
import { useAuth } from '../../../contexts/AuthContext';
import { ContentSkeleton } from '../../../shared/LoadingFrame';
import { axisKnowledgeLink, axisPeopleLink, axisProjectsLink, meetingDetailLink } from '../../../shared/appLinks';
import { fetchFollowUps, fetchRecentMeetings, useFollowUpList, useTodaySection } from './todayData';
import { useLocalDay } from '../calendarDay';
import { followUpLink, followUpSourceLink } from './followUpLinks';
import './today.css';

const commitmentsPath = axisPeopleLink('commitments');
const groups = {
  overdue: { icon: Clock3, title: '已逾期的承诺', unit: '项', dateLabel: '到期', axis: '人物轴 · 全部承诺', to: commitmentsPath },
  due: { icon: CalendarDays, title: '本周内将到期的承诺', unit: '项', dateLabel: '到期', axis: '人物轴 · 全部承诺', to: commitmentsPath },
  unresolved: { icon: CircleHelp, title: '超过两周未解决的问题', unit: '个', dateLabel: '提出', axis: '项目轴 · 全部问题', to: axisProjectsLink('questions') },
  judgments: { icon: Lightbulb, title: '近 7 天新增判断', unit: '条', dateLabel: '入库', axis: '知识轴 · 全部判断', to: axisKnowledgeLink('cognition') },
} satisfies Record<MeetingTodayBucket, object>;

const calendar = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });
const fullDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
const shortDate = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });
const finishTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function Retry({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <div className="mt-retry" role="status">{message}<button type="button" onClick={onRetry}>重试</button></div>;
}

function Heading({ title, link, to }: { title: string; link: string; to: string }) {
  return <div className="mt-heading">
    <h2>{title}</h2>
    <Link to={to}>{link} <span aria-hidden="true">→</span></Link>
  </div>;
}

function Item({ item, bucket, full }: { item: MeetingTodayItem; bucket: MeetingTodayBucket; full?: boolean }) {
  const date = Date.parse(item.date);
  const line = [
    item.owner, Number.isFinite(date) ? (full ? fullDate : shortDate).format(date) + groups[bucket].dateLabel : null,
    item.meetingId ? '查看来源会议' : null,
  ].filter(Boolean).join(' · ');
  const body = <><span>{item.text}</span>{line && <small>{line}</small>}</>;
  return <li>{item.meetingId
    ? <Link to={followUpSourceLink(item.meetingId, bucket)}>{body}</Link>
    : <div>{body}</div>}
  {item.meetingId && (bucket === 'overdue' || bucket === 'due') && <CommitmentTrace id={item.id} meetingId={item.meetingId} />}
  </li>;
}

interface RowProps {
  bucket: MeetingTodayBucket;
  count: number;
  items: MeetingTodayItem[];
}

function FollowUpRow({ bucket, count, items }: RowProps) {
  const { icon: Icon, title, unit } = groups[bucket];
  const summary = <>
    <Icon className={'mt-label' + (bucket === 'overdue' ? ' mt-late' : '')} aria-hidden size={17} />
    <span className="mt-title">{title}</span>
    <span className="mt-count">{count} {unit}</span>
  </>;
  return count === 0
    ? <div className="mt-row mt-empty-row">{summary}</div>
    : <details className="mt-group">
        <summary className="mt-row">{summary}<ChevronRight aria-hidden className="mt-caret" size={15} /></summary>
        <div className="mt-details">
          {items.length > 0 && <ul>{items.map(item => <Item key={item.id} item={item} bucket={bucket} />)}</ul>}
          <div className="mt-more">
            {items.length > 0 && items.length < count && <span>仅显示 {items.length} {unit}</span>}
            <Link to={followUpLink(bucket)} aria-label={'查看全部' + title}>
              查看全部 {count} {unit} <span aria-hidden="true">→</span>
            </Link>
          </div>
        </div>
      </details>;
}

function FollowUps({ stats }: { stats: Required<MeetingTodayStats> }) {
  const { commitments, openQuestions, newJudgments, previews } = stats;
  return <div className="mf-fade-in">
    {commitments.overdue > 0 && <FollowUpRow bucket="overdue" count={commitments.overdue} items={previews.overdue} />}
    <FollowUpRow bucket="due" count={commitments.dueThisWeek} items={previews.due} />
    <FollowUpRow bucket="unresolved" count={openQuestions.longUnresolved} items={previews.unresolved} />
    <FollowUpRow bucket="judgments" count={newJudgments.total} items={previews.judgments} />
  </div>;
}

function FollowUpList({ bucket, workspace }: { bucket: MeetingTodayBucket; workspace: string }) {
  const { title, axis, to, unit } = groups[bucket];
  const { items, total, status, next, load, refreshed } = useFollowUpList(bucket);
  return <div className="meeting-today">
    <div className="mt-content mt-follow-ups">
      <header>
        <div className="mt-context">
          <Link to="/meeting/today"><span aria-hidden="true">←</span> 返回今天</Link>
          <span>·</span> {workspace} · 全库
        </div>
        <h1>{title}</h1>
        <div className="mt-heading">
          <p aria-live="polite">{total != null && `共 ${total} ${unit}`}</p>
          <Link to={to}>{axis} <span aria-hidden="true">→</span></Link>
        </div>
      </header>
      {refreshed && status === 'ready' && <p role="status">列表已更新，已从头显示。</p>}
      {items.length > 0 && <ul className="mt-follow-up-list mf-fade-in" aria-label={title}>
        {items.map(item => <Item key={item.id} item={item} bucket={bucket} full />)}
      </ul>}
      {status === 'loading' && (items.length === 0
        ? <ContentSkeleton variant="list" rows={5} label="正在读取跟进明细…" />
        : <p role="status">正在读取跟进明细…</p>)}
      {status === 'error' && <Retry message="跟进明细暂时无法加载" onRetry={load} />}
      {status === 'ready' && !items.length && <p role="status">暂无符合条件的记录。</p>}
      {status === 'ready' && next !== null && <button className="mt-load-more" type="button" onClick={load}>加载更多</button>}
    </div>
  </div>;
}

function RecentMeetings() {
  const recent = useTodaySection(fetchRecentMeetings, 'meeting:today:recent');
  return <section aria-label="最近完成的解析">
    <Heading title="最近完成的解析" link="会议库" to="/meeting/library" />
    {recent.status === 'loading' && <ContentSkeleton variant="list" rows={4} label="正在读取解析记录…" />}
    {recent.status === 'error' && <Retry message="解析记录暂时无法加载" onRetry={recent.retry} />}
    {recent.status === 'ready' && (!recent.data.length
      ? <div className="mt-empty"><strong>暂无新解析</strong><p>新会议处理完成后会出现在这里。</p></div>
      : <ul className="mf-fade-in">
          {recent.data.map(({ id, title, time }) => <li key={id}>
            <Link className="mt-row mt-meeting" to={meetingDetailLink(id)}>
              <span className="mt-title">{title}</span>
              {Number.isFinite(time) && <time dateTime={new Date(time).toISOString()}>{shortDate.format(time)} {finishTime.format(time)}</time>}
              <ChevronRight aria-hidden className="mt-caret" size={15} />
            </Link>
          </li>)}
        </ul>)}
  </section>;
}

function TodayView({ date, workspace }: { date: Date; workspace: string }) {
  const stats = useTodaySection(fetchFollowUps, 'meeting:today:followups:' + date.toDateString());
  return <div className="meeting-today">
    <div className="mt-content">
      <header>
        <div className="mt-context">{calendar.format(date)} <span>·</span> {workspace} · 全库</div>
        <ScopeInbox/>
        <h1>今天先跟进什么</h1>
        {stats.status === 'ready' && <p className="mt-summary">
          {stats.data.commitments.total} 项承诺待跟进，{stats.data.openQuestions.total} 个问题未解决。
        </p>}
      </header>
      <div className="mt-columns">
        <section aria-label="需要跟进">
          <Heading title="需要跟进" link="全部承诺" to={commitmentsPath} />
          {stats.status === 'loading' && <ContentSkeleton variant="list" rows={4} label="正在读取跟进数据…" />}
          {stats.status === 'error' && <Retry message="跟进数据暂时无法加载" onRetry={stats.retry} />}
          {stats.status === 'ready' && <FollowUps stats={stats.data} />}
        </section>
        <RecentMeetings />
      </div>
    </div>
  </div>;
}

export function MeetingToday() {
  const { currentWorkspace } = useAuth();
  const date = useLocalDay();
  const [params] = useSearchParams();
  const bucket = params.get('followUp');
  if (!currentWorkspace) {
    return <div className="meeting-today"><div className="mt-content" role="status">请先选择工作区。</div></div>;
  }
  const key = currentWorkspace.id + ':' + date.toDateString();
  if (bucket && Object.hasOwn(groups, bucket)) {
    return <FollowUpList key={key + ':' + bucket} bucket={bucket as MeetingTodayBucket} workspace={currentWorkspace.name} />;
  }
  return <TodayView key={key} date={date} workspace={currentWorkspace.name} />;
}
