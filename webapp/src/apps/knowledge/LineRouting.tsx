import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { GraphContext } from './graphApi';
import { RouteImpact } from './RouteImpact';
export function LineRouting({ ctx, line }: { ctx: GraphContext; line: string }) {
  const [open, toggle] = useState(false);
  return (
    <details className="kb-rule-panel" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>查看归属依据与匹配规则</summary>
      <p>
        <Link
          to={'/kb/routes?tab=rules' + (ctx.scopeId ? '&scopeId=' + encodeURIComponent(ctx.scopeId) : '')}
        >
          查看全部规则与停用影响
        </Link>
      </p>
      {open && <RouteImpact {...ctx} line={line} />}
    </details>
  );
}
