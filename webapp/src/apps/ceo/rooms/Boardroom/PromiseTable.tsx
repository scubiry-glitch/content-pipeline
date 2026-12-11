// Boardroom · ④ 该向董事会交代的承诺
// 数据源: GET /api/v1/ceo/boardroom/promises?focus=board（与塔台同一份 v_commitment_ledger）
// P6.12：只列董事承担的 + 已逾期的（与塔台同一判定：7 天宽限），其余在塔台承诺看板。
// 董事本人承担的承诺由后端标 owner_is_director 并排在前面（G-B7）；逾期的按最近滑掉的排前。

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useSelectedScopes } from '../../shared/ScopePicker';
import { PersonChip } from '../../shared/PersonChip';
import { ceoTowerLink } from '../../../../shared/appLinks';

interface ApiPromise {
  id: string;
  what: string;
  owner: string | null;
  due_at: string | null;
  status: string;
  source: 'mn' | 'ceo';
  person_id: string | null;
  person_role: string | null;
  progress?: number;
  /** 归属人与某位 ceo_directors 同名 —— 董事会厅最该先看到的几条 */
  owner_is_director?: boolean;
  /** 已逾期（有截止日、过了 7 天宽限、未办结） */
  overdue?: boolean;
}

const DAY_MS = 86_400_000;
const GRACE_DAYS = 7;
/** 净逾期天数（扣 7 天宽限，与塔台一致）；未逾期返回 0 */
function overdueDays(dueAt: string | null): number {
  if (!dueAt) return 0;
  const due = Date.parse(dueAt);
  if (!Number.isFinite(due)) return 0;
  return Math.max(0, Math.floor((Date.now() - due) / DAY_MS) - GRACE_DAYS);
}

const STATUS_TONE = (status: string): { bg: string; ink: string; border: string; label: string } => {
  // 兼容 mn (on_track/at_risk/done/slipped) + ceo (in_progress/done/late/dropped)
  if (status === 'done' || status === 'completed') {
    return { bg: 'rgba(106,154,92,0.2)', ink: '#A6CC9A', border: 'rgba(106,154,92,0.5)', label: '已完成' };
  }
  if (status === 'late' || status === 'slipped') {
    return { bg: 'rgba(168,69,30,0.18)', ink: '#FFB89A', border: 'rgba(168,69,30,0.5)', label: '延期' };
  }
  if (status === 'at_risk') {
    return { bg: 'rgba(196,155,77,0.18)', ink: '#F3D27A', border: 'rgba(196,155,77,0.5)', label: '风险中' };
  }
  if (status === 'on_track') {
    return { bg: 'rgba(95,163,158,0.18)', ink: '#A6E0D8', border: 'rgba(95,163,158,0.5)', label: '进行中' };
  }
  if (status === 'in_progress') {
    return { bg: 'rgba(212,168,75,0.18)', ink: '#F3D27A', border: 'rgba(212,168,75,0.5)', label: '进行中' };
  }
  if (status === 'dropped') {
    return { bg: 'rgba(180,180,180,0.15)', ink: 'rgba(232,239,242,0.55)', border: 'rgba(180,180,180,0.4)', label: '放弃' };
  }
  return { bg: 'rgba(180,180,180,0.15)', ink: 'rgba(232,239,242,0.55)', border: 'rgba(180,180,180,0.4)', label: status };
};

const PROMISE_PREVIEW = 12;

export function PromiseTable() {
  const scopeIds = useSelectedScopes();
  const [items, setItems] = useState<ApiPromise[] | null>(null);
  /** 后端 LIMIT 50；total 是截断前的真实条数 */
  const [total, setTotal] = useState(0);
  /** 全量（截断前）由董事承担的条数 */
  const [directorOwned, setDirectorOwned] = useState(0);
  const [loading, setLoading] = useState(true);
  /** 全账本条数（focus 之前） */
  const [ledgerTotal, setLedgerTotal] = useState<number | null>(null);
  /** 默认只展开前 PROMISE_PREVIEW 条，避免整页被 50 行表格拉长 */
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const q = scopeIds.length > 0 ? `&scopes=${scopeIds.join(',')}` : '';
    fetch(`/api/v1/ceo/boardroom/promises?focus=board${q}`)
      .then((r) => r.json())
      .then((d: { items: ApiPromise[]; total?: number; directorOwned?: number; ledgerTotal?: number }) => {
        if (cancelled) return;
        setItems(d.items ?? []);
        setTotal(Number(d.total ?? d.items?.length ?? 0));
        setDirectorOwned(Number(d.directorOwned ?? 0));
        setLedgerTotal(d.ledgerTotal ?? null);
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scopeIds.join(',')]);

  // 只显示 API 真实数据 (空就空)
  const display: Array<{
    what: string;
    owner: string;
    status: string;
    source: 'mn' | 'ceo';
    person_id?: string | null;
    person_role?: string | null;
    director?: boolean;
    dueAt: string | null;
    overdueDays: number;
  }> =
    (items ?? []).map((p) => ({
      dueAt: p.due_at,
      overdueDays: p.overdue ? overdueDays(p.due_at) : 0,
      what: p.what,
      owner: p.owner ?? '—',
      status: p.status,
      source: p.source,
      person_id: p.person_id,
      person_role: p.person_role,
      director: Boolean(p.owner_is_director),
    }));

  return (
    <div>
      {loading && (
        <div style={{ fontSize: 11, color: 'rgba(240,232,214,0.5)', fontStyle: 'italic', marginBottom: 8 }}>
          加载承诺…
        </div>
      )}
      <div
        style={{
          display: 'flex',
          gap: 14,
          marginBottom: 10,
          alignItems: 'baseline',
          flexWrap: 'wrap',
          fontFamily: 'var(--mono)',
          fontSize: 10,
          color: 'rgba(240,232,214,0.55)',
        }}
      >
        <span>
          该交代 {total || display.length} 条
          {total > display.length ? `（已取 ${display.length}）` : ''}
        </span>
        <span
          style={{ color: directorOwned > 0 ? '#A6CC9A' : 'rgba(240,232,214,0.55)' }}
          title="归属人与 ceo_directors 里的董事同名（按姓名比对，可能漏配）"
        >
          董事承担 {directorOwned} 条
        </span>
        <Link
          to={ceoTowerLink()}
          style={{
            marginLeft: 'auto',
            color: 'inherit',
            textDecoration: 'underline',
            opacity: 0.8,
          }}
        >
          {ledgerTotal != null && ledgerTotal > total ? `账本共 ${ledgerTotal} 条，其余看塔台承诺看板 →` : '逾期与责任分布看塔台 →'}
        </Link>
      </div>
      <table className="ceo-card-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            {['截止', '承诺', '责任人', '状态'].map((h, i) => (
              <th
                key={i}
                style={{
                  textAlign: 'left',
                  fontFamily: 'var(--mono)',
                  fontSize: 10,
                  color: 'rgba(240,232,214,0.45)',
                  letterSpacing: '0.15em',
                  textTransform: 'uppercase',
                  padding: '8px 10px',
                  borderBottom: '1px solid rgba(212,168,75,0.15)',
                }}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(expanded ? display : display.slice(0, PROMISE_PREVIEW)).map((p, i) => {
            const tone = STATUS_TONE(p.status);
            return (
              <tr key={i}>
                <td style={{ padding: '10px 10px', borderBottom: '1px solid rgba(212,168,75,0.08)', fontFamily: 'var(--mono)', fontSize: 10.5, whiteSpace: 'nowrap', color: p.overdueDays > 0 ? '#FFB89A' : 'rgba(240,232,214,0.55)' }}>
                  {p.dueAt ? p.dueAt.slice(0, 10) : '—'}
                  {p.overdueDays > 0 && <div style={{ fontSize: 9.5, marginTop: 2 }}>逾期 {p.overdueDays} 天</div>}
                </td>
                <td
                  style={{
                    padding: '10px 10px',
                    fontSize: 13,
                    color: '#F0E8D6',
                    fontFamily: 'var(--serif)',
                    borderBottom: '1px solid rgba(212,168,75,0.08)',
                  }}
                >
                  {p.what}
                </td>
                <td
                  style={{
                    padding: '10px 10px',
                    fontSize: 12,
                    color: 'rgba(240,232,214,0.7)',
                    borderBottom: '1px solid rgba(212,168,75,0.08)',
                  }}
                >
                  {p.director && (
                    <span
                      style={{
                        fontFamily: 'var(--mono)',
                        fontSize: 9,
                        padding: '2px 7px',
                        marginRight: 6,
                        background: 'rgba(106,154,92,0.18)',
                        color: '#A6CC9A',
                        borderRadius: 99,
                        letterSpacing: 0.2,
                      }}
                      title="董事本人承担的承诺"
                    >
                      董事
                    </span>
                  )}
                  {p.owner === '—' ? (
                    <span>—</span>
                  ) : (
                    <PersonChip
                      personId={p.person_id ?? null}
                      name={p.owner}
                      role={p.person_role ?? null}
                      tone="#D4A84B"
                      size="sm"
                    />
                  )}
                </td>
                <td
                  style={{
                    padding: '10px 10px',
                    borderBottom: '1px solid rgba(212,168,75,0.08)',
                  }}
                >
                  <span
                    style={{
                      fontFamily: 'var(--mono)',
                      fontSize: 10.5,
                      padding: '3px 9px',
                      background: tone.bg,
                      color: tone.ink,
                      border: `1px solid ${tone.border}`,
                      borderRadius: 99,
                      letterSpacing: 0.3,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {tone.label}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!loading && display.length === 0 && (
        <div style={{ padding: '14px 0', fontSize: 12.5, color: 'rgba(240,232,214,0.55)', fontStyle: 'italic' }}>
          没有董事承担或已逾期的承诺。
        </div>
      )}
      {display.length > PROMISE_PREVIEW && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{
            marginTop: 10,
            padding: '5px 12px',
            fontFamily: 'var(--mono)',
            fontSize: 11,
            color: 'rgba(240,232,214,0.75)',
            background: 'transparent',
            border: '1px solid rgba(212,168,75,0.3)',
            borderRadius: 3,
            cursor: 'pointer',
          }}
        >
          {expanded ? '收起' : `展开其余 ${display.length - PROMISE_PREVIEW} 条`}
        </button>
      )}
    </div>
  );
}
