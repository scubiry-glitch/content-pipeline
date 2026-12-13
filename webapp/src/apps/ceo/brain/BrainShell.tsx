import { NavLink, Outlet } from 'react-router-dom';
import '../shared/workspaceLinks.css';

const SUB_PAGES = [
  { slug: 'expert-library', label: '专家库' },
  { slug: 'content-library', label: '内容库' },
  { slug: 'assets', label: '素材市集' },
  { slug: 'hot-topics', label: '热议题' },
  { slug: 'tasks', label: '任务队列' },
];

export function BrainShell() {
  return <main className="ceo-directory">
    <h1>外脑图书馆</h1>
    <nav aria-label="外脑图书馆">
      {SUB_PAGES.map(({ slug, label }) => <NavLink key={slug} to={slug}>{label}</NavLink>)}
    </nav>
    <Outlet />
  </main>;
}

export default BrainShell;
