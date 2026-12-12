import { Link } from 'react-router-dom';
import type { MeetingTodayItem, MeetingTodayStats } from '../../../api/meetingNotes';
import { useAuth } from '../../../contexts/AuthContext';
import { axisKnowledgeLink, axisPeopleLink, axisProjectsLink, meetingDetailLink, meetingTopicsLink } from '../../../shared/appLinks';
import { fetchFollowUps, fetchMeetingTitles, fetchRecentRuns, useLocalDay, useTodaySection } from './todayData';
import './today.css';

const commitmentsPath = axisPeopleLink('commitments');
const calendar = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });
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

function Item({ item, label }: { item: MeetingTodayItem; label: string }) {
  const date = Date.parse(item.date);
  const line = [
    item.owner, Number.isFinite(date) ? shortDate.format(date) + label : null,
    item.meetingId ? '查看来源会议' : null,
  ].filter(Boolean).join(' · ');
  const body = <><span>{item.text}</span>{line && <small>{line}</small>}</>;
  return <li>{item.meetingId
    ? <Link to={meetingTopicsLink(item.meetingId)}>{body}</Link>
    : <div>{body}</div>}
  </li>;
}

interface RowProps {
  tag: string;
  title: string;
  count: number;
  unit: string;
  items: MeetingTodayItem[];
  dateLabel: string;
  axisLink: string;
  highlight?: boolean;
}

function FollowUpRow({ tag, title, count, unit, items, dateLabel, axisLink, highlight }: RowProps) {
  const summary = <>
    <span className={'mt-label' + (highlight ? ' mt-late' : '')}>{tag}</span>
    <span className="mt-title">{title}</span>
    <span className="mt-count">{count} {unit}</span>
  </>;
  return count === 0
    ? <div className="mt-row mt-empty-row">{summary}</div>
    : <details className="mt-group">
        <summary className="mt-row">{summary}<span aria-hidden="true" className="mt-caret">›</span></summary>
        <div className="mt-details">
          {items.length > 0 && <ul>{items.map(item => <Item key={item.id} item={item} label={dateLabel} />)}</ul>}
          <div className="mt-more">
            {!items.length ? '明细暂不可用' : items.length < count ? `仅显示 ${items.length} ${unit}` : null}
            <Link to={axisLink}>前往对应账本 <span aria-hidden="true">→</span></Link>
          </div>
        </div>
      </details>;
}

function FollowUps({ stats }: { stats: Required<MeetingTodayStats> }) {
  const { commitments, openQuestions, newJudgments, previews } = stats;
  return <>
    {commitments.overdue > 0 && <FollowUpRow tag="逾期" title="已逾期的承诺" count={commitments.overdue} unit="项"
      items={previews.overdue} dateLabel="到期" axisLink={commitmentsPath} highlight />}
    <FollowUpRow tag="到期" title="本周内将到期的承诺" count={commitments.dueThisWeek} unit="项"
      items={previews.due} dateLabel="到期" axisLink={commitmentsPath} />
    <FollowUpRow tag="未决" title="超过两周未解决的问题" count={openQuestions.longUnresolved} unit="个"
      items={previews.unresolved} dateLabel="提出" axisLink={axisProjectsLink('questions')} />
    <FollowUpRow tag="判断" title="近 7 天新增判断" count={newJudgments.total} unit="条"
      items={previews.judgments} dateLabel="入库" axisLink={axisKnowledgeLink('cognition')} />
  </>;
}

function RecentMeetings() {
  const runs = useTodaySection(fetchRecentRuns);
  const titles = useTodaySection(fetchMeetingTitles);
  return <section aria-label="最近完成的解析">
    <Heading title="最近完成的解析" link="会议库" to="/meeting/library" />
    {runs.status === 'loading' && <p role="status">正在读取解析记录…</p>}
    {runs.status === 'error' && <Retry message="解析记录暂时无法加载" onRetry={runs.retry} />}
    {runs.status === 'ready' && (!runs.data.length
      ? <div className="mt-empty"><strong>暂无新解析</strong><p>新会议处理完成后会出现在这里。</p></div>
      : <>
          {titles.status === 'error' && <Retry message="会议标题暂时无法加载" onRetry={titles.retry} />}
          <ul>
            {runs.data.map(({ id, time }) => <li key={id}>
              <Link className="mt-row mt-meeting" to={meetingDetailLink(id)}>
                <span className="mt-title">{titles.data?.get(id) ?? (titles.status === 'loading' ? '正在读取会议标题…' : '查看会议纪要')}</span>
                {time > 0 && <time dateTime={new Date(time).toISOString()}>{shortDate.format(time)} {finishTime.format(time)}</time>}
                <span aria-hidden="true" className="mt-caret">›</span>
              </Link>
            </li>)}
          </ul>
        </>)}
  </section>;
}

function TodayView({ date, workspace }: { date: Date; workspace: string }) {
  const stats = useTodaySection(fetchFollowUps);
  return <div className="meeting-today">
    <div className="mt-content">
      <header>
        <div className="mt-context">{calendar.format(date)} <span>·</span> {workspace} · 全库</div>
        <h1>今天先跟进什么</h1>
        {stats.status === 'ready' && <p className="mt-summary">
          {stats.data.commitments.total} 项承诺待跟进，{stats.data.openQuestions.total} 个问题未解决。
        </p>}
      </header>
      <div className="mt-columns">
        <section aria-label="需要跟进">
          <Heading title="需要跟进" link="执行账本" to={commitmentsPath} />
          {stats.status === 'loading' && <p role="status">正在读取跟进数据…</p>}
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
  if (!currentWorkspace) {
    return <div className="meeting-today"><div className="mt-content" role="status">请先选择工作区。</div></div>;
  }
  return <TodayView key={currentWorkspace.id + date.toDateString()} date={date} workspace={currentWorkspace.name} />;
}
