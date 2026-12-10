// Tower · ① 承诺看板 (4 列 kanban) + 窗口切换（默认近 60 天活跃，历史积压折叠）+ 就地快捷清理
// 数据源: /api/v1/ceo/tower/commitments → 按 status 分组到 4 列；快捷状态更新复用 PATCH /api/v1/commitments/:id/status

import { useCallback, useEffect, useMemo, useState } from 'react';
import { PersonChip } from '../../shared/PersonChip';
import { EmptyHint } from '../_shared/DataState';
import { useGlobalScope } from '../../shared/GlobalScopeFilter';
import { buildScopeQuery } from '../../_apiAdapters';
import { ceoPlanningApi } from '../../planning/planningApi';

interface ApiCommitment {
  id: string;
  owner_name: string | null;
  beneficiary_name: string | null;
  what: string;
  due_at: string | null;
  days_overdue: number;
  status: string; // on_track | at_risk | done | slipped
  source_meeting_title: string | null;
  created_at?: string | null;
}

interface TowerCard {
  id?: string;
  owner: string;
  beneficiary: string | null;
  date: string;
  text: string;
  due: string;
  hasDue: boolean;
  late: boolean;
  warn: boolean;
  done: boolean;
}

type ColName = '○ 提出（无死线）' | '◐ 进行中' | '⊗ 逾期' | '✓ 完成';
const COLUMN_DEFS: { name: ColName; tone: string }[] = [
  { name: '○ 提出（无死线）', tone: '#7BA9C2' },
  { name: '◐ 进行中', tone: '#C49B4D' },
  { name: '⊗ 逾期', tone: '#C46A50' },
  { name: '✓ 完成', tone: '#5FA39E' },
];

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return iso.slice(5, 10);
}

/** 与 `api/src/modules/ceo/rooms/tower/ledger.ts` 的 OVERDUE_GRACE_DAYS 一致（有单测守不漂移）。 */
const OVERDUE_GRACE_DAYS = 7;

/** 净逾期天数：扣除宽限后的天数；无截止日时 days_overdue 恒为 0，所以也恒为 0。 */
function netOverdue(c: ApiCommitment): number {
  return Math.max(0, c.days_overdue - OVERDUE_GRACE_DAYS);
}

/** 逾期（G-T1 唯一口径）：有截止日，且净逾期 > 0 或被明确标记滑落。无截止日一律不算。 */
function isLateCommitment(c: ApiCommitment): boolean {
  return Boolean(c.due_at) && (netOverdue(c) > 0 || c.status === 'slipped');
}

function fmtDueLabel(c: ApiCommitment): string {
  if (c.status === 'done') return '已完成';
  const net = netOverdue(c);
  if (net > 0) return `逾期 ${net} 天`;
  // 宽限内：已过截止日但还没算逾期，显式说明，避免与逾期列混淆
  if (c.days_overdue > 0) return `宽限内（第 ${c.days_overdue} 天）`;
  if (!c.due_at) return '未排期';
  return `截止 ${c.due_at.slice(0, 10)}`;
}

function plusDaysIso(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(d);
}

function adaptToKanban(items: ApiCommitment[]): { name: ColName; tone: string; count: number; cards: TowerCard[] }[] {
  const groups: Record<ColName, TowerCard[]> = {
    '○ 提出（无死线）': [],
    '◐ 进行中': [],
    '⊗ 逾期': [],
    '✓ 完成': [],
  };
  for (const c of items) {
    const rawOwner = (c.owner_name ?? '').trim();
    const owner = !rawOwner || /^(说话人|Speaker|未知)/.test(rawOwner) ? '未具名' : rawOwner;
    const late = isLateCommitment(c);
    const card: TowerCard = {
      id: c.id,
      owner,
      beneficiary: c.beneficiary_name ? c.beneficiary_name.trim() : null,
      date: fmtDate(c.created_at ?? null),
      text: c.what,
      due: fmtDueLabel(c),
      hasDue: Boolean(c.due_at),
      late,
      warn: !late && c.days_overdue > 0,
      done: c.status === 'done',
    };
    if (c.status === 'done') groups['✓ 完成'].push(card);
    else if (late) groups['⊗ 逾期'].push(card);
    else if (!c.due_at) groups['○ 提出（无死线）'].push(card);
    else groups['◐ 进行中'].push(card);
  }
  return COLUMN_DEFS.map((d) => ({
    name: d.name,
    tone: d.tone,
    count: groups[d.name].length,
    cards: groups[d.name].slice(0, 8),
  }));
}

export function CommitmentKanban({ onChanged }: { onChanged?: () => void }) {
  const { scopeIds } = useGlobalScope();
  const scopeKey = scopeIds.join(',');
  const [items, setItems] = useState<ApiCommitment[] | null>(null);
  // G-T2/G-T4：把「加载中 / 查不到 / 真的没有」分开，空列不再同时代表这三种情况
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'failed'>('loading');
  // G-T3：LIMIT 前的总数，用来显示「还有多少没显示」
  const [total, setTotal] = useState(0);
  const [historicalCount, setHistoricalCount] = useState(0);
  const [includeHistory, setIncludeHistory] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const load = useCallback(() => {
    const baseQ = buildScopeQuery(scopeIds);
    const sep = baseQ ? '&' : '?';
    const histParam = includeHistory ? `${sep}includeHistory=1` : `${sep}windowDays=60`;
    fetch(`/api/v1/ceo/tower/commitments${baseQ}${histParam}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        setItems((d?.items as ApiCommitment[]) ?? []);
        setTotal(Number(d?.total ?? (d?.items as ApiCommitment[])?.length ?? 0));
        setHistoricalCount(Number(d?.historicalCount ?? 0));
        // 后端 source='empty' 表示查询失败或视图缺失，不能渲染成「一列都没有」
        setLoadState(d?.source === 'empty' ? 'failed' : 'ready');
      })
      .catch(() => {
        setItems([]);
        setTotal(0);
        setLoadState('failed');
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, includeHistory]);

  useEffect(() => {
    load();
  }, [load]);

  const handleTriage = async (id: string, action: 'done' | 'cancelled' | 'due7') => {
    setBusyId(id);
    setToast(null);
    try {
      if (action === 'done') {
        await ceoPlanningApi.setCommitmentStatus(id, { status: 'done', note: '塔台看板标记办结' });
        setToast('已标记为办结');
      } else if (action === 'cancelled') {
        await ceoPlanningApi.setCommitmentStatus(id, { status: 'cancelled', note: '塔台看板标记作废' });
        setToast('已作废该承诺');
      } else {
        const due = plusDaysIso(7);
        await ceoPlanningApi.setCommitmentStatus(id, { status: 'on_track', newDue: due, note: `塔台补设截止日 ${due}` });
        setToast(`已补设截止日 ${due}`);
      }
      load();
      onChanged?.();
    } catch (e: any) {
      setToast(`操作失败：${e?.message ?? '请稍后重试'}`);
    } finally {
      setBusyId(null);
    }
  };

  // G-T3：total 是 LIMIT 前的 COUNT(*) OVER ()，不等就说明这一页不全
  const truncated = (items?.length ?? 0) < total;

  const columns = useMemo(() => {
    if (!items || items.length === 0) {
      return COLUMN_DEFS.map((d) => ({ name: d.name, tone: d.tone, count: 0, cards: [] }));
    }
    return adaptToKanban(items);
  }, [items]);

  if (loadState === 'failed') {
    // G-T2/G-T4：失败必须可区分。空看板会被读成「没有承诺要管」
    return <EmptyHint>承诺看板查询失败。这不代表当前没有承诺，请稍后重试。</EmptyHint>;
  }
  if (loadState === 'loading') {
    return <EmptyHint>加载中…</EmptyHint>;
  }

  return (
    <div>
      {/* 窗口切换与历史积压提示 */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          marginBottom: 12,
          fontSize: 12,
          color: 'rgba(232,239,242,0.7)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            onClick={() => setIncludeHistory(false)}
            style={{
              padding: '3px 10px',
              borderRadius: 4,
              border: `1px solid ${!includeHistory ? '#5FA39E' : 'rgba(95,163,158,0.28)'}`,
              background: !includeHistory ? 'rgba(95,163,158,0.2)' : 'transparent',
              color: !includeHistory ? '#E8EFF2' : 'rgba(232,239,242,0.6)',
              fontSize: 11.5,
              cursor: 'pointer',
            }}
          >
            近 60 天活跃
          </button>
          <button
            type="button"
            onClick={() => setIncludeHistory(true)}
            style={{
              padding: '3px 10px',
              borderRadius: 4,
              border: `1px solid ${includeHistory ? '#C49B4D' : 'rgba(95,163,158,0.28)'}`,
              background: includeHistory ? 'rgba(196,155,77,0.2)' : 'transparent',
              color: includeHistory ? '#FFD9A0' : 'rgba(232,239,242,0.6)',
              fontSize: 11.5,
              cursor: 'pointer',
            }}
          >
            含历史积压{!includeHistory && historicalCount > 0 ? `（另有 ${historicalCount} 条未维护）` : ''}
          </button>
          {historicalCount > 0 && (
            <button
              type="button"
              disabled={batchBusy}
              onClick={async () => {
                setBatchBusy(true);
                setToast(null);
                try {
                  const res = await ceoPlanningApi.batchTriageCommitments({
                    mode: 'archive_stale_undated',
                    olderThanDays: 60,
                    scopeId: scopeIds.length === 1 ? scopeIds[0] : null,
                    limit: 100,
                  });
                  setToast(res.updated > 0 ? `已批量归档 ${res.updated} 条超 60 天无死线历史承诺` : '没有可归档的超 60 天无死线承诺');
                  load();
                  onChanged?.();
                } catch (e: any) {
                  setToast(`批量清理失败：${e?.message ?? '请稍后重试'}`);
                } finally {
                  setBatchBusy(false);
                }
              }}
              style={{
                padding: '3px 10px',
                borderRadius: 4,
                border: '1px solid rgba(196,106,80,0.45)',
                background: 'rgba(196,106,80,0.12)',
                color: '#FFB89A',
                fontSize: 11.5,
                cursor: batchBusy ? 'wait' : 'pointer',
              }}
            >
              {batchBusy ? '清理中…' : '批量清理 60 天前无死线'}
            </button>
          )}
        </div>
        {truncated && (
          <span style={{ fontFamily: 'var(--mono)', fontSize: 11, color: '#FFD9A0' }}>
            仅最新 {items?.length ?? 0} 条，共 {total} 条（更早的未加载）
          </span>
        )}
        {toast && (
          <span style={{ fontFamily: 'var(--mono)', fontSize: 11, color: '#7FD6A0' }}>{toast}</span>
        )}
      </div>

      <div
        className="ceo-kanban-cols"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, 1fr)',
          gap: 12,
        }}
      >
        {columns.map((col) => (
          <div
            key={col.name}
            style={{
              background: 'rgba(0,0,0,0.2)',
              border: '1px solid rgba(95,163,158,0.18)',
              borderTop: `2px solid ${col.tone}`,
              borderRadius: 4,
              padding: '12px 12px 14px',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'baseline',
                paddingBottom: 8,
                borderBottom: `1px solid ${col.tone}30`,
                marginBottom: 4,
              }}
            >
              <span
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: 11,
                  color: col.tone,
                  fontWeight: 600,
                  letterSpacing: 0.3,
                }}
              >
                {col.name}
              </span>
              <span
                style={{
                  fontFamily: 'var(--serif)',
                  fontStyle: 'italic',
                  fontSize: 14,
                  color: col.tone,
                  fontWeight: 600,
                }}
              >
                {col.cards.length < col.count ? `${col.cards.length} / ${col.count}` : col.count}
              </span>
            </div>
            {col.cards.length === 0 && (
              <div style={{ fontSize: 11, color: 'rgba(232,239,242,0.4)', fontStyle: 'italic', padding: '8px 4px' }}>—</div>
            )}
            {col.cards.map((c, i) => (
              <div
                key={c.id ?? i}
                style={{
                  padding: '8px 10px',
                  background: c.late
                    ? 'rgba(196,106,80,0.1)'
                    : c.warn
                    ? 'rgba(196,155,77,0.1)'
                    : c.done
                    ? 'rgba(95,163,158,0.06)'
                    : 'rgba(0,0,0,0.15)',
                  border: `1px solid ${c.late ? 'rgba(196,106,80,0.4)' : c.warn ? 'rgba(196,155,77,0.4)' : 'rgba(95,163,158,0.18)'}`,
                  borderRadius: 3,
                  fontSize: 11.5,
                  color: '#E8EFF2',
                  opacity: c.done ? 0.65 : 1,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    marginBottom: 4,
                    fontFamily: 'var(--mono)',
                    fontSize: 9.5,
                    color: 'rgba(232,239,242,0.55)',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                    <PersonChip name={c.owner} tone="#5FA39E" size="sm" />
                    {c.beneficiary && (
                      <>
                        <span style={{ opacity: 0.5 }}>→</span>
                        <PersonChip name={c.beneficiary} tone="#5FA39E" size="sm" />
                      </>
                    )}
                  </span>
                  <span>{c.date}</span>
                </div>
                <div
                  style={{
                    fontFamily: 'var(--serif)',
                    fontStyle: 'italic',
                    fontSize: 12.5,
                    marginBottom: 5,
                    lineHeight: 1.4,
                  }}
                >
                  {c.text}
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span
                    style={{
                      fontFamily: 'var(--mono)',
                      fontSize: 9.5,
                      color: c.late ? '#FFB89A' : 'rgba(232,239,242,0.5)',
                      fontWeight: c.late ? 600 : 400,
                    }}
                  >
                    {c.due}
                  </span>
                  {c.id && !c.done && (
                    <span style={{ display: 'inline-flex', gap: 4 }}>
                      <button
                        type="button"
                        disabled={busyId === c.id}
                        onClick={() => void handleTriage(c.id!, 'done')}
                        title="标记办结"
                        style={{ padding: '1px 5px', fontSize: 10, borderRadius: 3, whiteSpace: 'nowrap', border: '1px solid rgba(95,163,158,0.45)', background: 'rgba(95,163,158,0.12)', color: '#7FD6A0', cursor: 'pointer' }}
                      >
                        ✓办结
                      </button>
                      {(!c.hasDue || c.late) && (
                        <button
                          type="button"
                          disabled={busyId === c.id}
                          onClick={() => void handleTriage(c.id!, 'due7')}
                          title="补设 7 天后为截止日"
                          style={{ padding: '1px 5px', fontSize: 10, borderRadius: 3, whiteSpace: 'nowrap', border: '1px solid rgba(196,155,77,0.45)', background: 'transparent', color: '#FFD9A0', cursor: 'pointer' }}
                        >
                          +7天
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyId === c.id}
                        onClick={() => void handleTriage(c.id!, 'cancelled')}
                        title="标记作废/无需跟进"
                        style={{ padding: '1px 5px', fontSize: 10, borderRadius: 3, whiteSpace: 'nowrap', border: '1px solid rgba(196,106,80,0.4)', background: 'transparent', color: 'rgba(232,239,242,0.6)', cursor: 'pointer' }}
                      >
                        ×作废
                      </button>
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
