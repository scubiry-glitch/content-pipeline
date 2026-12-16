import { Suspense, useEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { ArrowUpRight, BookOpen, CalendarDays, ChevronDown, ChevronRight, ClipboardCheck, Folder, GitBranch, Layers, Menu, Users, PanelLeft, Plus, Settings2, X } from 'lucide-react';
import { axisPeopleLink } from '../../shared/appLinks';
import { PageLoading } from '../../shared/WorkspaceScreen';
import { WorkspacePill } from '../../components/WorkspacePill';
import { MeetingScopeProvider, useMeetingScope } from '../../prototype/meeting/_scopeContext';
import { LibraryScopeShortcut, ScopePill } from '../../prototype/meeting/AxisScopeControls';
import { meetingAdmin, meetingDestination, meetingNav, meetingSection } from './navigation';
import { preloadMeetingPath } from './preload';
import { preloadKnowledgePath } from '../knowledge/preload';
import '../../prototype/meeting/_tokens.css';
import '../../prototype/meeting/meetingMobile.css';
import './meeting-shell.css';

const icons = {
  today: CalendarDays, library: Folder, people: Users, projects: Layers,
  knowledge: BookOpen, evolution: GitBranch, review: ClipboardCheck,
};

export function MeetingShell() {
  return <MeetingScopeProvider><MeetingLayout /></MeetingScopeProvider>;
}

function MeetingLayout() {
  const { pathname, search } = useLocation();
  const { effectiveScopeId } = useMeetingScope();
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 860px)').matches);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const main = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(false);
  const [admin, setAdmin] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const collapsed = compact && !narrow;
  const section = meetingSection(pathname, search);
  const axis = /^\/meeting\/(axes\/|longitudinal|scopes)/.test(pathname);
  const current = meetingNav.find(it => it.label === section);
  const params = new URLSearchParams(search);
  const tab = params.get('tab');
  const dossier = pathname.startsWith('/meeting/people/');
  const managed = section === '管理';
  const subitems = managed ? meetingAdmin : current?.children;
  const activeChild = subitems?.find(it => {
    const [path, q] = it.to.split('?');
    return path === pathname && new URLSearchParams(q).get('tab') === tab;
  }) ?? subitems?.find(it => it.to.split('?')[0] === pathname);
  const title = activeChild?.label ?? section;

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 860px)');
    const update = () => { setNarrow(mq.matches); setOpen(false); };
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    setOpen(false);
    setAdmin(managed);
    setExpanded(section);
  }, [pathname, search, managed, section]);
  useEffect(() => {
    if (!open) return;
    const content = main.current;
    const opener = trigger.current;
    if (content) content.inert = true;
    dismiss.current?.focus();
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('keydown', close);
      if (content) content.inert = false;
      opener?.focus();
    };
  }, [open]);

  const children = (items: typeof meetingAdmin) => <div className="mn-subnav">
    {items.map(item => {
      const dest = meetingDestination(item.to, effectiveScopeId);
      return <Link key={item.to} to={dest}
        aria-current={activeChild?.to === item.to ? 'page' : undefined}
        onMouseEnter={() => { void preloadMeetingPath(dest); }}
        onFocus={() => { void preloadMeetingPath(dest); }}
        onClick={() => setOpen(false)}>{item.label}</Link>;
    })}
  </div>;

  return <div className="meeting-proto mn-layout" data-compact={collapsed}>
    {narrow && open && <button type="button" className="mn-scrim" aria-label="关闭导航" tabIndex={-1} onClick={() => setOpen(false)} />}
    {(!narrow || open) && <aside className="mn-rail" id="meeting-navigation"
      role={narrow ? 'dialog' : undefined} aria-modal={narrow || undefined} aria-label="会议导航">
      <div className="mn-brand">
        <Link to="/" title="返回中枢大堂" aria-label="返回中枢大堂"><span>会</span>{!collapsed && '会议'}</Link>
        {narrow && <button ref={dismiss} aria-label="收起导航" onClick={() => setOpen(false)}><X size={18} /></button>}
      </div>
      {!collapsed && <WorkspacePill tone="light" size="xs" />}
      <Link to="/meeting/new" title="新建会议" aria-label="新建会议" className="mn-create"
        onMouseEnter={() => { void preloadMeetingPath('/meeting/new'); }}
        onFocus={() => { void preloadMeetingPath('/meeting/new'); }}
        onClick={() => setOpen(false)}><Plus size={17} />{!collapsed && '新建会议'}</Link>
      <nav aria-label="会议导航">
        {meetingNav.map((item) => {
          const Icon = icons[item.id];
          const active = item.label === section;
          const submenu = item.id === 'review' && item.children;
          const show = expanded === item.label && !collapsed;
          const dest = meetingDestination(item.to, effectiveScopeId);
          return <div key={item.id} data-entry={item.id}>
            <div className="mn-nav-row">
            <Link to={dest} className="mn-nav-item" title={item.label} aria-label={item.label}
              aria-current={active ? 'page' : undefined}
              onMouseEnter={() => { void preloadMeetingPath(dest); }}
              onFocus={() => { void preloadMeetingPath(dest); }}
              onClick={() => { setExpanded(item.label); setOpen(false); }}>
              <Icon size={17} />{!collapsed && item.label}
            </Link>
            {submenu && !collapsed && <button type="button" aria-label={item.label + '子导航'} aria-expanded={show}
              onClick={() => setExpanded(show ? null : item.label)}><ChevronDown size={15}/></button>}
            </div>
            {show && submenu && children(submenu)}
          </div>;
        })}
        <button className="mn-nav-item mn-admin" aria-expanded={admin && !collapsed} title="管理" aria-label="管理" onClick={() => {
          if (collapsed) setCompact(false);
          setAdmin(collapsed || !admin);
        }}>
          <Settings2 size={17} />{!collapsed && <>管理<ChevronDown size={15} /></>}
        </button>
        {admin && !collapsed && children(meetingAdmin)}
      </nav>
      <div className="mn-rail-foot">
        <Link className="mn-nav-item" to="/kb" title="知识库" aria-label="知识库"
          onMouseEnter={() => { void preloadKnowledgePath('/kb'); }}
          onFocus={() => { void preloadKnowledgePath('/kb'); }}>{!collapsed && '知识库'}<ArrowUpRight size={16}/></Link>
        {!narrow && <button className="mn-nav-item" aria-label={compact ? '展开导航' : '收起导航'} title={compact ? '展开导航' : '收起导航'} onClick={() => setCompact(!compact)}>
          <PanelLeft size={16}/>{!compact && '收起导航'}
        </button>}
      </div>
    </aside>}
    <main ref={main} className={dossier ? 'mn-main mn-person-main' : 'mn-main'}>
      {(narrow || (!axis && pathname !== '/meeting/library')) && <header className="mn-toolbar">
        {narrow && <button ref={trigger} aria-label="打开导航" title="打开导航" aria-controls="meeting-navigation" aria-expanded={open} onClick={() => setOpen(true)}><Menu size={19} /></button>}
        {dossier ? <nav className="mn-person-trail" aria-label="档案导航">
          <Link to={axisPeopleLink('commitments', params.get('scopeId'))} aria-label="返回人物轴">人物轴</Link>
          <ChevronRight size={14} aria-hidden />
          <span aria-current="page">人物档案</span>
        </nav> : <span>{title}</span>}
        {pathname === '/meeting/today' && <LibraryScopeShortcut />}
        {((axis && narrow) || (pathname === '/meeting/generation-center' && tab === 'versions')) && <ScopePill />}
        {narrow && ['/meeting/library','/meeting/today'].includes(pathname) && <Link to="/meeting/new" className="mn-create"><Plus size={15} />新建</Link>}
      </header>}
      <div className="mn-outlet">
        <Suspense fallback={<PageLoading />}>
          <Outlet />
        </Suspense>
      </div>
    </main>
  </div>;
}
