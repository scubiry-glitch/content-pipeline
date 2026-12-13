import { ArrowUpRight, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import './workspaceLinks.css';

export interface WorkspaceLink {
  title: string;
  description: string;
  to: string;
  icon: LucideIcon;
}

export function WorkspaceLinks({ links }: { links: WorkspaceLink[] }) {
  return <div className="ceo-links">
    {links.map(({ title, description, icon: Icon, to }) => (
      <Link key={to} to={to}>
        <Icon size={21} strokeWidth={1.7} aria-hidden="true" />
        <h2>{title}</h2>
        <ArrowUpRight size={17} aria-hidden="true" />
        <p>{description}</p>
      </Link>
    ))}
  </div>;
}
