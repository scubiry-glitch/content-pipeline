import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { FileUp, Plus, Search } from 'lucide-react';
import { useAuth } from '../../../contexts/AuthContext';
import { WorkspacePill } from '../../../components/WorkspacePill';
import { MomentDeck } from '../../../shared/moments/MomentDeck';
import { PortalCommandPalette } from '../PortalCommandPalette';
import { getTimeContext } from '../portalShared';
import { InkLandscape } from './InkLandscape';
import { DeskPlanning } from './DeskPlanning';
import { DeskRail, RecentInputs, RecentChanges } from './DeskSections';
import { useDeskFeed, type DeskFeed } from './useDeskFeed';
import '../portal.css';
import './integrated-home.css';

const channels = [
  ['会议', '/meeting/today'], ['知识库', '/kb'], ['经营全景', '/ceo/internal/ceo'],
  ['专家顾问', '/expert-library'], ['内容工坊', '/tasks'],
];
const periods = { today: '今天', week: '本周', review: '复盘' };
export type DeskPeriod = keyof typeof periods;

function DeskHeader({ signals }: Pick<DeskFeed, 'signals'>) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen(value => !value);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const dark = typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
  return <>
    <header className="desk-header">
      <Link to="/" title="返回原首页" className="desk-brand">
        <svg viewBox="0 0 34 34" width="30" height="30" aria-hidden="true">
          <rect width="34" height="34" rx="8" fill="var(--desk-seal)" />
          <path d="M7 25V9l10 11L27 8v17M7 19l6-6m8 0 6 6" fill="none" stroke="#fffaf0" strokeWidth="2.3" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx="17" cy="9" r="2" fill="#fffaf0" />
        </svg>墨凡
      </Link>
      <nav aria-label="频道">
        <Link aria-current="page" to="/home-preview">工作台</Link>
        {channels.map(([label, path]) => <Link key={path} to={path}>{label}</Link>)}
      </nav>
      <div className="desk-tools">
        <button className="desk-search" aria-label="快捷导航，⌘ K 或 Ctrl K" onClick={() => setOpen(true)}>
          <Search size={15} /><kbd>⌘ K</kbd>
        </button>
        <WorkspacePill size="xs" tone={dark ? 'dark' : 'light'} />
      </div>
    </header>
    {open && <PortalCommandPalette open onClose={() => setOpen(false)}
      recentMeetings={signals.filter(s => s.source === 'meeting').map(s => ({
        id: s.key.slice('meeting:'.length), title: s.title, date: s.date,
      }))} />}
  </>;
}

function Brief({ feed, period, act }: {
  feed: DeskFeed; period: DeskPeriod; act: ReturnType<typeof getTimeContext>['defaultAct'];
}) {
  const { plan, stats, loading } = feed;
  const overdue = stats?.commitments?.overdue;
  const due = stats?.commitments?.dueThisWeek;
  if (plan && period === 'review') {
    const { decisionChanges, falsifiedAssumptions } = plan.weeklyReview;
    return <>本周有 <b>{decisionChanges.length}</b> 项决策变更或待核对，<b>{falsifiedAssumptions.length}</b> 个假设被推翻。</>;
  }
  if (plan && (period === 'week' || act === 'dusk' && plan.agenda.length)) {
    const done = plan.agenda.filter(item => item.state === 'done').length;
    return <>本周安排了 <b>{plan.agenda.length}</b> 件事，已办结 <b>{done}</b> 件。</>;
  }
  if (plan?.dailyFocus.length) {
    return <>今天有 <b>{plan.dailyFocus.length}</b> 件事值得关注{overdue
      ? <>。有 <b>{overdue}</b> 项承诺已逾期</> : due ? <>。本周有 <b>{due}</b> 项承诺到期</> : null}。</>;
  }
  if (overdue) return <>有 <b>{overdue}</b> 项逾期承诺，先看看谁需要跟进。</>;
  if (due) return <>本周有 <b>{due}</b> 项承诺到期。</>;
  if (loading) return <>正在整理今天的工作…</>;
  return <>从最近的会议和资料开始，安排下一步。</>;
}

function WorkspaceDesk({ workspaceId, name }: { workspaceId: string; name?: string }) {
  const feed = useDeskFeed(workspaceId);
  const [params, setParams] = useSearchParams();
  const toolbar = useRef<HTMLDivElement>(null);
  const value = params.get('tab');
  const period = value === 'week' || value === 'review' ? value : 'today';
  function switchPeriod(next: DeskPeriod) {
    const updated = new URLSearchParams(params);
    if (next === 'today') updated.delete('tab');
    else updated.set('tab', next);
    if (next !== period) setParams(updated);
    if (toolbar.current && toolbar.current.getBoundingClientRect().top < 0) {
      toolbar.current.scrollIntoView({ block: 'start' });
    }
  }
  const [time, setTime] = useState(getTimeContext);
  useEffect(() => {
    const timer = setInterval(() => setTime(getTimeContext()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return <div className="portal-atlas integrated-home">
    <div className="desk-wrap">
      <DeskHeader signals={feed.signals} />
      <main>
        <div className="desk-hero">
          <InkLandscape />
          <div className="desk-intro">
            <div className="desk-date">{time.dateStampCn}</div>
            <h1>{time.greeting}{name && '，' + name}</h1>
            <p><Brief feed={feed} period={period} act={time.defaultAct} /></p>
          </div>
        </div>
        <div className="desk-toolbar" ref={toolbar}>
          <div role="group" aria-label="规划周期">
            {(Object.keys(periods) as DeskPeriod[]).map(key =>
              <button key={key} aria-pressed={period === key} onClick={() => switchPeriod(key)}>{periods[key]}</button>)}
          </div>
          <div className="desk-ingest">
            <Link to="/kb/ingest"><FileUp size={15} />上传资料</Link>
            <Link to="/meeting/new"><Plus size={16} />新建会议</Link>
          </div>
        </div>
        {!!feed.failed.length && <div role="status" className="desk-warning">
          {feed.failed.join('、')}暂时无法读取
          <button onClick={feed.reload}>重试</button>
        </div>}
        <div className="desk-grid">
          <div className="desk-stream">
            <DeskPlanning workspaceId={workspaceId} feed={feed} period={period} onWeek={() => switchPeriod('week')} />
            <RecentChanges feed={feed} />
            <MomentDeck />
            <RecentInputs feed={feed} />
          </div>
          <DeskRail feed={feed} onWeek={() => switchPeriod('week')} />
        </div>
      </main>
    </div>
  </div>;
}

export default function IntegratedHome() {
  const { user, currentWorkspace } = useAuth();
  if (!currentWorkspace?.id) return <div className="integrated-home portal-atlas">
    <main className="desk-wrap desk-empty">请先<Link to="/settings/workspaces">选择工作区</Link>，再查看工作台。</main>
  </div>;
  return <WorkspaceDesk key={JSON.stringify([user?.id, currentWorkspace.id])} workspaceId={currentWorkspace.id} name={user?.name} />;
}
