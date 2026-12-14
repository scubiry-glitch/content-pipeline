import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { ArrowRight, ArrowUpRight } from 'lucide-react';
import { useAuth } from '../../../../contexts/AuthContext';
import plum from '../../../../shared/ink/plum.svg';
import bamboo from '../../../../shared/ink/bamboo.svg';
import { WorkspaceMoments } from '../../../../shared/moments/WorkspaceMoments';
import { followUpLink } from '../../../../apps/meeting/today/followUpLinks';
import { PRISM_ROOMS } from '../../../../apps/ceo/shared/PrismRegistry';
import { fetchRoomsPulse, priorityRoom, roomStatus, type RoomsPulse } from '../../../../apps/ceo/shared/roomPulse';
import { getTimeContext } from '../../portalShared';
import { DeskHeader } from '../DeskHeader';
import { RecentChanges } from '../DeskSections';
import { InkLandscape } from '../InkLandscape';
import { useDeskFeed, type DeskFeed } from '../useDeskFeed';
import { emblems } from './Ribbons';
import { StudioBody } from './DirectoryFeeds';
import { ExpertDesk } from './ExpertDesk';
import { sections, channelPath, type DeskPage, type Section } from './sections';
import '../../portal.css';
import '../integrated-home.css';
import './channel.css';

function ChannelArt({ page }: { page: DeskPage }) {
  if (page === 'meetings' || page === 'knowledge') {
    const meeting = page === 'meetings';
    return <img className="desk-landscape" data-scene={meeting ? 'plum' : 'bamboo'} aria-hidden={true}
      src={meeting ? plum : bamboo} alt="" width="400" height="168" />;
  }
  const scenes = { ceo: 'sails', experts: 'pavilion', studio: 'study', moments: 'letters' } as const;
  return <InkLandscape scene={scenes[page]} />;
}

function Masthead({ page }: { page: DeskPage }) {
  const section = page === 'moments' ? null : sections[page];
  return <div className="desk-hero channel-head">
    <ChannelArt page={page} />
    <div className="desk-intro">
      <div className="desk-date">{getTimeContext().dateStampCn}</div>
      <h1>{section?.title ?? '全部信笺'}</h1>
      {section ? <div className="channel-actions">
        <Link to={section.action[1]}>{section.action[0]} <ArrowRight size={15} /></Link>
        <Link to={section.original}>原频道首页 <ArrowUpRight size={14} /></Link>
      </div> : <p>把会议和文档中值得重读的一句，留在这里。</p>}
    </div>
  </div>;
}

function Index({ page }: { page: Section }) {
  const meta = sections[page];
  return <aside className="channel-index" aria-label={meta.name + '常用页'}>
    <div className="desk-heading"><h2>常用页</h2><small>{meta.series}</small></div>
    {meta.lines.map(([label, to, note], i) => <Link key={to} to={to}>
      <i aria-hidden>0{i + 1}</i>
      <span>{label}<small>{note}</small></span>
      <ArrowUpRight size={15} />
    </Link>)}
  </aside>;
}

type Highlight = readonly [category: string, title: string, action: string, href: string];

function Feature({ page, item = sections[page].focus }: { page: Section; item?: Highlight }) {
  const [label, title, action, to] = item;
  return <Link className="channel-feature" to={to}>
    <img src={emblems[page]} alt="" />
    <div>
      <div className="channel-label">{label}</div>
      <h2>{title}</h2>
      <span>{action} <ArrowRight size={15} /></span>
    </div>
  </Link>;
}

function Records({ page, feed }: { page: 'meetings' | 'knowledge'; feed: DeskFeed }) {
  const meetings = page === 'meetings';
  const rows = feed.signals.filter(s => s.source === (meetings ? 'meeting' : 'document'));
  const [filter, setFilter] = useState('');
  const visible = rows.filter(s => s.title.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  const unavailable = feed.failed.includes(meetings ? '会议' : '文档');
  const count = feed.stats?.commitments;
  const feature: Highlight | undefined = meetings && count?.overdue
    ? ['承诺跟进', count.overdue + ' 项承诺已逾期，先从哪件事开始？', '核对逾期承诺', followUpLink('overdue')]
    : meetings && count?.dueThisWeek
      ? ['承诺跟进', '本周还有 ' + count.dueThisWeek + ' 项承诺到期。', '核对到期承诺', followUpLink('due')]
      : undefined;
  return <>
    <Feature page={page} item={feature} />
    <section className="channel-section">
      <div className="desk-heading">
        <h2>{meetings ? '最近的会议' : '近三十天入库'}</h2>
        {rows.length > 1 && <input className="channel-search" type="search" placeholder="筛选本栏"
          aria-label="按标题筛选本栏" value={filter} onChange={e => setFilter(e.target.value)} />}
      </div>
      {visible.length ? <div className="channel-list">
        {visible.map(row => <Link className="channel-row" key={row.key} to={row.href}>
          <small>{row.date?.slice(5, 10).replace('-', ' · ') || row.tag}</small>
          <strong>{row.title}</strong>
          <span>{meetings ? row.tag : row.note?.split(' · ').at(-1)}</span>
        </Link>)}
      </div> : <p className="desk-muted">{filter ? '本栏没有匹配的标题。' : feed.loading ? '正在读取…'
        : unavailable ? '暂时无法读取。' : meetings ? '还没有会议记录。' : '近三十天没有新文档，可以在文档库查看过去的资料。'}</p>}
    </section>
    {meetings ? <RecentChanges feed={feed} /> : <section className="channel-section">
      <div className="desk-heading"><h2>换一种读法</h2></div>
      <div className="channel-pair">
        <Link to="/kb/pivot">交叉分析 <ArrowUpRight size={14} /><small>按不同维度对照资料</small></Link>
        <Link to={channelPath('moments')}>时光小笺 <ArrowUpRight size={14} /><small>从一句摘录回到原文</small></Link>
      </div>
    </section>}
  </>;
}

function Business({ feed }: { feed: DeskFeed }) {
  const [pulse, setPulse] = useState<RoomsPulse>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    fetchRoomsPulse(signal).then(data => {
      if (!data?.rooms || !Array.isArray(data.savedSourceKeys)) throw Error('房间概览不可用');
      if (!signal.aborted) setPulse(data);
    }).catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt]);
  const first = pulse && priorityRoom(pulse);
  const room = PRISM_ROOMS.find(r => r.slug === first?.room);
  const agenda = feed.plan?.agenda;
  return <>
    <Feature page="ceo" item={room && first?.headline && !first.stale && !first.loadFailed
      ? ['今日先看 · ' + room.label, first.headline, '查看依据', '/ceo/internal/ceo/' + room.slug] : undefined} />
    <section className="channel-section">
      <div className="desk-heading"><h2>六棱镜</h2><Link to="/ceo/internal/ceo/panorama">全景画板 <ArrowUpRight size={14} /></Link></div>
      {failed && <p className="desk-warning" role="status">六室摘要暂不可用
        <button onClick={()=>{setFailed(false); setAttempt(n=>n+1);}}>重试</button></p>}
      <div className="channel-prism">
        {PRISM_ROOMS.map(({ slug, label }) => {
          const item = pulse?.rooms[slug];
          const status = pulse && roomStatus(item, pulse);
          return <Link key={slug} to={'/ceo/internal/ceo/' + slug} data-tone={status?.tone}>
            {label} <ArrowUpRight size={14} />
            <small>{status?.label ?? (failed ? '进入房间' : '读取中…')}</small>
          </Link>;
        })}
      </div>
    </section>
    {agenda && <section className="channel-section">
      <div className="desk-heading"><h2>本周安排</h2><Link to="/home-preview?tab=week">已办结 {agenda.filter(a=>a.state === 'done').length} / {agenda.length} <ArrowUpRight size={14} /></Link></div>
      <div className="channel-list">{agenda.filter(a=>a.state !== 'done').slice(0,4).map(a =>
        <Link key={a.sourceKey} className="channel-row" to="/home-preview?tab=week">
          <small>{a.state === 'delegated' ? '待回报' : '待办'}</small><strong>{a.title}</strong>
          {a.reviewOn && <span>{a.reviewOn.slice(5,10)} 回看</span>}
        </Link>)}</div>
      {!agenda.some(a=>a.state !== 'done') && <p className="desk-muted">{agenda.length ? '本周安排都已办结。' : '本周还没有安排。'}</p>}
    </section>}
  </>;
}

function ChannelDesk({ page, workspaceId }: { page: DeskPage; workspaceId: string }) {
  const scope = page === 'meetings' || page === 'knowledge' || page === 'ceo' ? page : undefined;
  const feed = useDeskFeed(scope ? workspaceId : undefined, scope);
  return <div className="portal-atlas integrated-home channel-page" data-channel={page}>
    <div className="desk-wrap">
      <Masthead page={page} />
      <DeskHeader signals={feed.signals} page={page} />
      <main>
        {page === 'moments' ? <WorkspaceMoments /> : <div className="channel-columns">
          <div className="channel-main">
            {feed.failed.length > 0 && <div className="desk-warning" role="status">{feed.failed.join('、')}暂时无法读取
              <button onClick={feed.reload}>重试</button></div>}
            {page === 'meetings' || page === 'knowledge' ? <Records page={page} feed={feed} />
              : page === 'ceo' ? <Business feed={feed} />
              : page === 'experts' ? <ExpertDesk workspaceId={workspaceId} /> : <>
                <Feature page={page} />
                <StudioBody workspaceId={workspaceId} />
              </>}
          </div>
          <Index page={page} />
        </div>}
      </main>
    </div>
  </div>;
}

export default function ChannelPage() {
  const { user, currentWorkspace } = useAuth();
  const { channel } = useParams();
  if (!channel || channel !== 'moments' && !Object.hasOwn(sections, channel)) return <Navigate to="/home-preview" replace />;
  if (!currentWorkspace?.id) return <main className="portal-atlas integrated-home">
    <div className="desk-wrap desk-empty">请先<Link to="/settings/workspaces">选择工作区</Link>。</div>
  </main>;
  return <ChannelDesk page={channel as DeskPage} workspaceId={currentWorkspace.id}
    key={JSON.stringify([user?.id, currentWorkspace.id, channel])} />;
}
