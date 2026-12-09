import type { ReactNode } from 'react';
import { Icon, type IconName } from './_atoms';

export function ReviewSummary({ title, icon, count }: { title: string; icon: IconName; count?: ReactNode }) {
  return (
    <summary className="review-summary">
      <span className="review-symbol" aria-hidden="true"><Icon name={icon} size={19} /></span>
      <span className="review-heading">{title}</span>
      {count && <span className="review-count">{count}</span>}
      <span className="review-chevron" aria-hidden="true"><Icon name="chevronDown" size={16} /></span>
    </summary>
  );
}
