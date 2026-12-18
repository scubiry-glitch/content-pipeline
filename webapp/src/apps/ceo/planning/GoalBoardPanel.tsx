import { LedgerHistory } from '../../../shared/LedgerHistory';
import { planningEvidenceLink } from './planningEvidenceLink';
// webapp/src/apps/ceo/planning/GoalBoardPanel.tsx
// A5.2 CEO 规划台内嵌：目标看板 + 全局聚合（未解高张力、待核查事实）
// 只读 GET /api/v1/ceo/planning/goal-board（后端经 App 2 公开接口提供），无数据诚实展示空态。
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ceoPlanningApi, type CeoGoalBoardAggregate } from './planningApi';

export function GoalBoardPanel({
  scopeId,
  onAddToAgenda,
}: {
  scopeId: string | null;
  onAddToAgenda?: (lineKey: string, title: string, nextStep?: string) => Promise<void>;
}) {
  const [data, setData] = useState<CeoGoalBoardAggregate | null>(null);
  const [tab, setTab] = useState<'goals' | 'tensions' | 'facts'>('goals');
  const [collapsed, setCollapsed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    ceoPlanningApi
      .getGoalBoard(scopeId)
      .then((res) => {
        if (!cancelled) {
          setData(res);
          const isEmpty =
            (res.summary.totalLines ?? 0) === 0 &&
            (res.summary.unresolvedTensionCount ?? 0) === 0 &&
            (res.summary.pendingFactCheckCount ?? 0) === 0;
          if (isEmpty) setCollapsed(true);
        }
      })
      .catch((e) => {
        if (!cancelled) setError(String(e?.message ?? e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scopeId]);

  return (
    <section
      style={{
        borderRadius: 12,
        border: '1px solid rgba(217, 184, 142, 0.22)',
        background: 'rgba(20, 26, 36, 0.72)',
        padding: '14px 16px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <strong style={{ fontSize: 15, color: '#f4eee1' }}>
            目标看板与全局聚合
          </strong>
          {data && (
            <span style={{ marginLeft: 10, fontSize: 12, color: 'rgba(244,238,225,0.65)' }}>
              故事线 {data.summary.totalLines} · 已确认目标 {data.summary.confirmedGoals} · 未解高张力 {data.summary.unresolvedTensionCount} · 待核查事实 {data.summary.pendingFactCheckCount}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <Link to="/kb/storylines" style={{ fontSize: 12, color: '#93c5fd', textDecoration: 'none' }}>
            进入故事线 →
          </Link>
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            style={{ fontSize: 12, background: 'transparent', border: '1px solid rgba(244,238,225,0.2)', color: 'rgba(244,238,225,0.8)', borderRadius: 6, padding: '3px 8px', cursor: 'pointer' }}
          >
            {collapsed ? '展开 ▾' : '收起 ▴'}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div style={{ marginTop: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
            {[
              { id: 'goals' as const, label: `目标看板 (${data?.goalBoard.length ?? 0})` },
              { id: 'tensions' as const, label: `未解高张力 (${data?.unresolvedTensions.length ?? 0})` },
              { id: 'facts' as const, label: `待核查事实 (${data?.pendingFactChecks.length ?? 0})` },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                style={{
                  fontSize: 12,
                  padding: '4px 10px',
                  borderRadius: 999,
                  cursor: 'pointer',
                  border: tab === t.id ? '1px solid #d9b88e' : '1px solid rgba(244,238,225,0.18)',
                  background: tab === t.id ? 'rgba(217,184,142,0.18)' : 'transparent',
                  color: tab === t.id ? '#f4eee1' : 'rgba(244,238,225,0.68)',
                }}
              >
                {t.label}
              </button>
            ))}
          </div>

          {error && <div style={{ color: '#fca5a5', fontSize: 12 }}>加载目标看板失败：{error}</div>}
          {loading && !data && <div style={{ color: 'rgba(244,238,225,0.55)', fontSize: 12 }}>加载中…</div>}

          {data && tab === 'goals' && (
            data.goalBoard.length === 0 ? (
              <div style={{ fontSize: 12, color: 'rgba(244,238,225,0.55)' }}>当前工作区暂无故事线目标记录。</div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(280px, 100%), 1fr))', gap: 10 }}>
                {data.goalBoard.slice(0, 12).map((g) => (
                  <div
                    key={g.lineKey}
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      border: '1px solid rgba(244,238,225,0.12)',
                      background: 'rgba(255,255,255,0.03)',
                      fontSize: 12,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                      <Link
                        to={planningEvidenceLink(g.lineKey, scopeId, g.reference)}
                        style={{ color: '#f4eee1', fontWeight: 600, textDecoration: 'none' }}
                      >
                        {g.label}
                      </Link>
                      <span style={{ color: '#d9b88e', whiteSpace: 'nowrap' }}>{g.signalScore5.toFixed(1)}</span>
                    </div>
                    <div style={{ color: 'rgba(244,238,225,0.6)', marginTop: 4 }}>
                      {g.domainName ? `${g.domainName} · ` : ''}{g.subjectNames.join(' / ') || '未归属主体'}
                    </div>
                    <div style={{ marginTop: 6, color: g.goal ? '#a7f3d0' : 'rgba(244,238,225,0.45)' }}>
                      {g.goal ? `${g.goalConfirmed ? '✓ 已确认目标：' : '草稿目标：'}${g.goal}` : '尚未设定目标'}
                    </div>
                    {g.reference?.ledgerIds.filter(id => id.startsWith('commitment:')).map((id, i) => (
                      <span key={id}><Link style={{ color: '#d9b88e', marginRight: 8 }}
                        to={planningEvidenceLink(g.lineKey, scopeId, { ...g.reference!, ledgerIds: [id] })}>
                        承诺 {i + 1}
                      </Link><LedgerHistory kind="commitment" id={id.slice(11)} scopeId={scopeId} version={g.reference?.version} label="核对依据"/></span>
                    ))}
                    {g.riskAlerts.length > 0 && (
                      <div style={{ marginTop: 6, color: '#fcd34d' }}>风险：{g.riskAlerts.join(' · ')}</div>
                    )}
                    {onAddToAgenda && (
                      <button
                        type="button"
                        onClick={() => void onAddToAgenda(g.lineKey, `推进目标：${g.label}`, g.goal ?? g.riskAlerts[0])}
                        style={{
                          marginTop: 8,
                          fontSize: 11,
                          padding: '3px 8px',
                          borderRadius: 5,
                          border: '1px solid rgba(217,184,142,0.35)',
                          background: 'transparent',
                          color: '#d9b88e',
                          cursor: 'pointer',
                        }}
                      >
                        + 纳入本周议程
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )
          )}

          {data && tab === 'tensions' && (
            data.unresolvedTensions.length === 0 ? (
              <div style={{ fontSize: 12, color: 'rgba(244,238,225,0.55)' }}>当前无未解高张力分歧项。</div>
            ) : (
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: '#f4eee1', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {data.unresolvedTensions.slice(0, 15).map((t) => (
                  <li key={t.id}>
                    <span style={{ color: t.severity === 'high' ? '#fca5a5' : '#fcd34d', marginRight: 6 }}>
                      [{t.severity === 'high' ? '高张力' : '待复核'}]
                    </span>
                    <strong>{t.title}</strong> — {t.reason}
                  </li>
                ))}
              </ul>
            )
          )}

          {data && tab === 'facts' && (
            data.pendingFactChecks.length === 0 ? (
              <div style={{ fontSize: 12, color: 'rgba(244,238,225,0.55)' }}>当前无待核查事实项。</div>
            ) : (
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: '#f4eee1', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {data.pendingFactChecks.slice(0, 15).map((f, idx) => (
                  <li key={`${f.assetId}-${idx}`}>
                    <span style={{ color: '#fcd34d', marginRight: 6 }}>[{f.status}]</span>
                    {f.claim}
                    <span style={{ color: 'rgba(244,238,225,0.55)', marginLeft: 8 }}>来源：{f.title}</span>
                  </li>
                ))}
              </ul>
            )
          )}
        </div>
      )}
    </section>
  );
}
