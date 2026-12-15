import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { FileUp, Plus } from 'lucide-react';
import { useAuth } from '../../../contexts/AuthContext';
import { ChannelRibbons } from './channels/Ribbons';
import { DeskHeader } from './DeskHeader';
import { MomentDeck } from '../../../shared/moments/MomentDeck';
import { getTimeContext } from '../portalShared';
import { InkLandscape } from './InkLandscape';
import { DeskPlanning } from './DeskPlanning';
import { DeskRail, FollowUps, RecentInputs, RecentChanges } from './DeskSections';
import { ProfileEditor } from './ProfileEditor';
import { useDeskFeed, type DeskFeed } from './useDeskFeed';
import '../portal.css';
import './integrated-home.css';

const periods = { today: '今天', week: '本周', review: '复盘' };
export type DeskPeriod = keyof typeof periods;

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
  const { refresh } = useAuth();
  const [editing, setEditing] = useState(false);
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
      <div className={editing ? 'desk-hero is-editing' : 'desk-hero'}>
        <InkLandscape />
        <div className="desk-intro">
          <div className="desk-date">{time.dateStampCn}</div>
          <div className="desk-name-wrap">
            <h1>{time.greeting}{name && <>{'，'}<button type="button" className="desk-name" title="编辑昵称与花名册人物" onClick={() => setEditing(true)}>{name}</button></>}</h1>
            {editing && <ProfileEditor name={name ?? ''} onClose={() => setEditing(false)} onSaved={refresh} />}
          </div>
          <p><Brief feed={feed} period={period} act={time.defaultAct} /></p>
        </div>
      </div>
      <DeskHeader signals={feed.signals} />
      <main>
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
          <DeskPlanning workspaceId={workspaceId} feed={feed} period={period} onWeek={() => switchPeriod('week')} />
          <aside className="desk-rail"><FollowUps feed={feed} /></aside>
        </div>
        <ChannelRibbons feed={feed} />
        <div className="desk-grid">
          <div className="desk-stream">
            <RecentChanges feed={feed} />
            <div className="desk-moments">
              <div className="desk-heading"><h2>时光小笺</h2><Link to="/home-preview/moments">全部信笺 →</Link></div>
              <MomentDeck />
            </div>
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
