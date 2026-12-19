import {AngleTabs} from './AngleTabs';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  BookText, ChartNoAxesCombined, ChevronDown, FileText, GitFork, Inbox, LayoutDashboard,
  ListChecks, Network, Settings2, Workflow,
} from 'lucide-react';
import { knowledgeAdmin, knowledgeNav, knowledgeSection } from './navigation';
import { graphHref, graphSection, graphSections, type GraphSection, storylineSections, storylineView } from './storylineNavigation';
import { preloadKnowledgePath } from './preload';

const icons = [LayoutDashboard, GitFork, FileText, Network, ChartNoAxesCombined, BookText];
const adminIcons = [Inbox, Workflow, ListChecks];

export function KnowledgeNavigation({ collapsed, close }: { collapsed: boolean; close: () => void }) {
  const { pathname, search } = useLocation();
  const scopeId = new URLSearchParams(search).get('scopeId');
  const current = knowledgeSection(pathname);
  const inAdmin = knowledgeAdmin.some(i => i.to === current?.to);
  const [show, setShow] = useState(inAdmin);
  useEffect(() => setShow(inAdmin), [inAdmin, pathname]);
  function links(items: typeof knowledgeNav, symbols: typeof icons) {
    return items.map((item, i) => {
      const active = item.to === current?.to;
      const Icon = symbols[i];
      const scoped = scopeId && (item.to === '/kb/graph' || item.to === '/kb/storylines');
      const to = scoped ? item.to + '?' + new URLSearchParams({ scopeId }) : item.to;
      return <Link key={item.to} to={to} onClick={close}
        onMouseEnter={() => { void preloadKnowledgePath(item.to); }}
        onFocus={() => { void preloadKnowledgePath(item.to); }}
        className={'kb-nav-link' + (active ? ' active' : '')}
        title={item.label} aria-label={item.label} aria-current={active ? 'page' : undefined}>
        <Icon size={17} strokeWidth={1.75} aria-hidden="true" />{!collapsed && item.label}
      </Link>;
    });
  }
  return <nav className="kb-navigation" aria-label="知识库导航">
    {links(knowledgeNav, icons)}
    <button type="button" aria-label="管理" title="管理" aria-expanded={show} className="kb-nav-link kb-nav-manage" onClick={() => setShow(v => !v)}>
      <Settings2 size={17}/>{!collapsed && <>管理<ChevronDown size={15}/></>}
    </button>
    {show && links(knowledgeAdmin, adminIcons)}
  </nav>;
}

/** 页面内部二级导航。历史入口仍由各原视图承接，保留读写能力与权限。 */
export function KnowledgeSections() {
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  if (pathname === '/kb/storylines' || pathname === '/kb/storylines/') {
    const active = storylineView(params);
    return <nav className="kb-secondary-nav" aria-label="故事线页内导航">
      {storylineSections(params).map(({ key, label, to }) => (
        <Link key={key} to={to} aria-current={key === active ? 'page' : undefined}>{label}</Link>
      ))}
      <AngleTabs/>
    </nav>;
  }
  if (pathname === '/kb/graph' || pathname === '/kb/graph/') {
    const active = graphSection(params);
    return <nav className="kb-secondary-nav" aria-label="图谱页内导航">
      {(Object.keys(graphSections) as GraphSection[]).map(key => (
        <Link key={key} to={graphHref(key, params.get('scopeId'))} aria-current={key === active ? 'page' : undefined}>
          {graphSections[key]}
        </Link>
      ))}
    </nav>;
  }
  const section = params.get('section');
  const scope = params.get('scopeId');
  const source = params.get('source');
  const common = new URLSearchParams();
  if (scope) common.set('scopeId', scope);
  if (source) common.set('source', source);
  const suffix = common.size ? '?' + common : '';
  const variants: Record<string, string[][]> = {
    '/kb/ingest': [['进度', '/kb/ingest'], ['入库明细', '/kb/ingest?section=details']],
    '/kb/runs': [['运行状况', '/kb/runs'], ['调度与回执', '/kb/runs?section=schedule']],
  };
  const analysis = pathname === '/kb/pivot' || pathname === '/kb/timeline';
  const links = analysis
    ? [['透视矩阵', '/kb/pivot' + suffix], ['时间轴', '/kb/timeline' + suffix]]
    : variants[pathname];
  if (!links) return null;
  const selected = analysis ? Number(pathname === '/kb/timeline') :
    Number(section === (pathname === '/kb/runs' ? 'schedule' : 'details'));
  return <nav className="kb-secondary-nav" aria-label="切换视图">
    {links.map(([label, to], i) => <Link key={label} to={to}
      onMouseEnter={() => { void preloadKnowledgePath(to); }}
      onFocus={() => { void preloadKnowledgePath(to); }}
      aria-current={i === selected ? 'page' : undefined}>{label}</Link>)}
  </nav>;
}
