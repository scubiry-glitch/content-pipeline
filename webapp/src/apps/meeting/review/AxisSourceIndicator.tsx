// webapp/src/apps/meeting/review/AxisSourceIndicator.tsx
// 三轴面板右侧「数据源指示条」（ADR-006 P2.5 / PRD-014 M4.3）
// 通过 /api/v1/ledger/:kind 实时读取对应 L3 视图的 ViewMeta（来源、引文命中率、降级状态、待复核计数）。

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ViewMetaBar } from '../../../shared/ViewMetaBar';
import { relationReviewLink } from '../../../shared/appLinks';
import type { ViewMeta } from '../../../shared/viewMeta';
import { meetingV1Api } from '../v1Api';
import { findDisplayTab } from '../../../prototype/meeting/_axisDisplayTabs';
import { useMeetingScope } from '../../../prototype/meeting/_scopeContext';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type LedgerKind = 'commitments' | 'decisions' | 'assumptions' | 'questions' | 'risks' | 'judgments';

function resolveBackendAxis(axis: string): 'people' | 'projects' | 'knowledge' | null {
  if (axis === '人物') return 'people';
  if (axis === '项目') return 'projects';
  if (axis === '知识') return 'knowledge';
  return null;
}

function resolveLedgerKind(axis: string, tab: string): LedgerKind {
  if (axis === '人物') return 'commitments';
  if (axis === '项目') {
    if (tab === 'assumptions') return 'assumptions';
    if (tab === 'questions') return 'questions';
    if (tab === 'risks') return 'risks';
    if (tab === 'responsibility') return 'commitments';
    return 'decisions';
  }
  return 'judgments';
}

export function AxisSourceIndicator({ axis, tab }: { axis: string; tab: string }) {
  const navigate = useNavigate();
  const scope = useMeetingScope();
  const [meta, setMeta] = useState<ViewMeta | null>(null);
  const [unownedCount, setUnownedCount] = useState(0);

  const backendAxis = resolveBackendAxis(axis);
  const displayTab = backendAxis ? findDisplayTab(backendAxis, tab) : undefined;
  const ledgerKind = resolveLedgerKind(axis, tab);
  const scopeId = scope.kindId !== 'all' && UUID_RE.test(scope.effectiveScopeId) ? scope.effectiveScopeId : null;

  useEffect(() => {
    if (!backendAxis) return;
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
  }, [backendAxis, ledgerKind, scopeId]);

  if (!backendAxis) return null;

  return (
    <ViewMetaBar
      compact
      meta={meta}
      sourceRefs={displayTab?.source.refs}
      unownedCount={unownedCount}
      onOpenReview={() => navigate(relationReviewLink())}
    />
  );
}
