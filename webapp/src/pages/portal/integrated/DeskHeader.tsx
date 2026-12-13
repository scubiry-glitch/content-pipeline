import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { MailOpen, Search } from 'lucide-react';
import { WorkspacePill } from '../../../components/WorkspacePill';
import { PortalCommandPalette } from '../PortalCommandPalette';
import { channelKeys, channelPath, sections, type DeskPage } from './channels/sections';
import type { DeskFeed } from './useDeskFeed';

export function DeskHeader({ signals, page }: Pick<DeskFeed, 'signals'> & { page?: DeskPage }) {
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
        <Link aria-current={!page ? 'page' : undefined} to="/home-preview">工作台</Link>
        {channelKeys.map(id => <Link key={id} aria-current={page === id ? 'page' : undefined}
          to={channelPath(id)}>{sections[id].name}</Link>)}
      </nav>
      <div className="desk-tools">
        <Link className="desk-letter" aria-current={page === 'moments' ? 'page' : undefined}
          to={channelPath('moments')}><MailOpen size={15} />全部信笺</Link>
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
