import type { ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router-dom';
import { findRoomBySlug } from '../../shared/PrismRegistry';
import { FreshnessBadge, type RoomId } from './DataState';
import './roomHero.css';

export function RoomHomeLink() {
  return <Link className="ceo-room-return" to="/ceo/internal/ceo">
    <ArrowLeft size={15} aria-hidden="true" />CEO 主页
  </Link>;
}

export function RoomHeader({ slug, children }: { slug: RoomId; children: ReactNode }) {
  const room = findRoomBySlug(slug);
  return <header className="ceo-room-header">
    <RoomHomeLink />
    <h1>{room?.label}</h1>
    <p>{room?.question}</p>
    <div className="ceo-room-metrics">
      <FreshnessBadge room={slug} />
      {children}
    </div>
  </header>;
}
