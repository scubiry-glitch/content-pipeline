import type { ReactNode } from 'react';
import { Icon, type IconName } from './_atoms';

export function ReviewSummary({ title, icon, count }: { title: string; icon: IconName; count?: ReactNode }) {
  return (
    <div className="review-summary">
      <span className="review-symbol" aria-hidden="true"><Icon name={icon} size={19} /></span>
      <span className="review-heading">{title}</span>
      {count && <span className="review-count">{count}</span>}
    </div>
  );
}
