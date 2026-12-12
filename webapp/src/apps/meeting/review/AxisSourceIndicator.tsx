// webapp/src/apps/meeting/review/AxisSourceIndicator.tsx
// 三轴面板右侧「数据源指示条」（ADR-006 P2.5 / PRD-014 M4.3）
// 通过 /api/v1/ledger/:kind 实时读取对应 L3 视图的 ViewMeta（来源、引文命中率、降级状态、待复核计数）。

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ViewMetaBar } from '../../../shared/ViewMetaBar';
import { relationReviewLink } from '../../../shared/appLinks';
import type { ViewMeta } from '../../../shared/viewMeta';
import { meetingV1Api } from '../v1Api';
import { useMeetingScope } from '../../../prototype/meeting/_scopeContext';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type LedgerKind = 'commitments' | 'decisions' | 'assumptions' | 'questions' | 'risks' | 'judgments';

export function AxisSourceIndicator({ kind: ledgerKind, sourceRefs }: { kind: LedgerKind; sourceRefs?: string[] }) {
  const navigate = useNavigate();
  const scope = useMeetingScope();
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [unownedCount, setUnownedCount] = useState(0);

  const scopeId = scope.kindId !== 'all' && UUID_RE.test(scope.effectiveScopeId) ? scope.effectiveScopeId : null;

  useEffect(() => {
    let cancelled = false;
    meetingV1Api
      .getLedger(ledgerKind, { scopeId, limit: 50 })
      .then((res) => {
        if (cancelled) return;
        setMeta(res.meta);
        if (ledgerKind === 'commitments') {
          setUnownedCount((res.items ?? []).filter((x: any) => Boolean(x?.unowned)).length);
        } else {
          setUnownedCount(0);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMeta({ source: 'unknown', freshness: null, display_state: 'degraded', proposed_relation_count: 0 });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [ledgerKind, scopeId]);


  return (
    <ViewMetaBar
      compact
      meta={meta}
      sourceRefs={sourceRefs}
      unownedCount={unownedCount}
      onOpenReview={() => navigate(relationReviewLink())}
    />
  );
}
